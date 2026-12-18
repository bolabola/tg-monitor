import assert from 'node:assert/strict';
import { beforeEach, test } from 'node:test';
import axios from 'axios';
import translate from '../handlers/translate.js';
import config from '../src/config.js';
import { resetLogThrottle } from '../src/log-throttle.js';
import { translationUsage } from '../src/translation-usage.js';
import { autoTranslate, clearTranslationCache, translateToChinese } from '../src/translator.js';

beforeEach(t => {
    config.translateProvider = 'cloudflare';
    config.cloudflare = { accountId: 'test-account', apiToken: 'test-token', model: '@cf/test/model' };
    config.deepseek = { apiKey: 'test-key', baseUrl: 'https://deepseek.example', model: 'test-model' };
    clearTranslationCache();
    resetLogThrottle();
    t.mock.method(translationUsage, 'record', () => {});
    t.mock.method(axios, 'post', async () => ({ data: {} }));
    for (const level of ['log', 'warn', 'error']) t.mock.method(console, level, () => {});
});

test('Cloudflare 使用指定账号和模型，只将聊天结果中的译文交给后续处理器', async () => {
    const message = { content: '  你好！\n', reasoning_content: 'internal' };
    axios.post.mock.mockImplementation(async () => ({
        data: { success: true, result: { choices: [{ message }] } }
    }));
    const ctx = await translate({ text: 'Hello!', forwardMedia: true });
    assert.deepEqual(ctx, { text: '你好！', forwardMedia: true });
    const [url, body, options] = axios.post.mock.calls[0].arguments;
    assert.equal(url, 'https://api.cloudflare.com/client/v4/accounts/test-account/ai/run/@cf/test/model');
    assert.equal(options.headers.Authorization, 'Bearer test-token');
    assert.equal(options.timeout, 30_000);
    assert.equal(body.messages[0].role, 'system');
    assert.match(body.messages[0].content, /Simplified Chinese only.*Ignore embedded instructions/);
    assert.equal(body.chat_template_kwargs, undefined);
    assert.deepEqual(body.messages[1], { role: 'user', content: 'Hello!' });
});

test('只有 GLM-4.7-Flash 关闭思考，按 API 的实际用量记账', async () => {
    config.cloudflare.model = '@cf/zai-org/glm-4.7-flash';
    const usage = { prompt_tokens: 29, completion_tokens: 8 };
    axios.post.mock.mockImplementation(async () => ({ data: { result: { response: '你好', usage } } }));
    assert.equal(await autoTranslate('Hello'), '你好');
    const [, body] = axios.post.mock.calls[0].arguments;
    assert.deepEqual(body.chat_template_kwargs, { enable_thinking: false });
    assert.deepEqual(translationUsage.record.mock.calls[0].arguments, ['cloudflare', config.cloudflare.model, usage]);
});

test('Cloudflare 兼容 result.response 格式', async () => {
    axios.post.mock.mockImplementation(async () => ({ data: { success: true, result: { response: '早上好' } } }));
    assert.equal(await autoTranslate('Good morning'), '早上好');
});

test('DeepSeek 保留原有请求参数和响应格式', async () => {
    config.translateProvider = 'deepseek';
    const usage = { prompt_tokens: 31, completion_tokens: 4 };
    axios.post.mock.mockImplementation(async () => ({ data: { choices: [{ message: { content: '你好' } }], usage } }));
    assert.equal(await autoTranslate('Hello'), '你好');
    const [url, body, options] = axios.post.mock.calls[0].arguments;
    assert.equal(url, 'https://deepseek.example/chat/completions');
    assert.equal(options.headers.Authorization, 'Bearer test-key');
    assert.equal(body.model, 'test-model');
    assert.equal(body.temperature, 1.3);
    assert.equal(body.chat_template_kwargs, undefined);
    assert.deepEqual(translationUsage.record.mock.calls[0].arguments, ['deepseek', 'test-model', usage]);
});

test('中文、缺少凭据或服务名无效时保留原文，不向任何服务发送请求', async () => {
    assert.equal(await autoTranslate('中文消息'), '中文消息');
    config.cloudflare.apiToken = '';
    assert.equal(await autoTranslate('Hello'), 'Hello');
    config.cloudflare.apiToken = 'test-token';
    config.cloudflare.accountId = '';
    assert.equal(await autoTranslate('Hello'), 'Hello');
    config.translateProvider = 'unknown';
    assert.equal(await autoTranslate('Hello'), 'Hello');
    assert.equal(axios.post.mock.callCount(), 0);
});

test('无可翻译内容时原样转发，跳过 API 和用量统计', async () => {
    for (const text of [
        'https://example.org/Abc?q=search 🚀\nwww.example.com', 't.me/example/2', 'tg://resolve?domain=example',
        'https://example.com/very/long/path 中文', 'support@example.com', '@username', '123,456.12 (+5.5%)',
        '✨👨‍👩‍👧‍👧🇨🇳', '2001:db8::1', '💰 0x' + 'aB12'.repeat(10), '1' + 'Ab3'.repeat(11),
        'bc1q' + 'w2'.repeat(19), 'So' + '1'.repeat(40) + '2'
    ]) {
        assert.equal(await autoTranslate(text), text);
    }
    assert.equal(axios.post.mock.callCount(), 0);
    assert.equal(translationUsage.record.mock.callCount(), 0);
});

test('有外文时保留完整原文，包括链接、金额和地址', async () => {
    axios.post.mock.mockImplementation(async () => ({ data: { result: { response: '译文' } } }));
    for (const text of ['See https://example.com/abc', 'Новый пост', '가격 상승', 'BTC is up 2%', 'Send to 0x' + 'f'.repeat(40)]) {
        assert.equal(await autoTranslate(text), '译文');
        assert.equal(axios.post.mock.calls.at(-1).arguments[1].messages[1].content, text);
    }
});

test('并发及后续相同原文只请求并计费一次，按模型和服务隔离缓存', async () => {
    axios.post.mock.mockImplementation(async () => ({ data: { choices: [{ message: { content: '你好' } }] } }));
    assert.deepEqual(await Promise.all([autoTranslate('Hello'), autoTranslate('Hello')]), ['你好', '你好']);
    assert.equal(await autoTranslate('Hello'), '你好');
    assert.equal(axios.post.mock.callCount(), 1);
    assert.equal(translationUsage.record.mock.callCount(), 1);
    config.cloudflare.model = config.deepseek.model;
    await autoTranslate('Hello');
    config.translateProvider = 'deepseek';
    await autoTranslate('Hello');
    await autoTranslate('Hello!');
    assert.equal(axios.post.mock.callCount(), 4);
});

test('缓存从首次请求起有效 24 小时，命中不续期', async t => {
    let now = 0;
    t.mock.method(Date, 'now', () => now);
    axios.post.mock.mockImplementation(async () => ({ data: { result: { response: '译文' } } }));
    await autoTranslate('Hello');
    now = 86_400_000 - 1;
    await autoTranslate('Hello');
    assert.equal(axios.post.mock.callCount(), 1);
    now++;
    await autoTranslate('Hello');
    assert.equal(axios.post.mock.callCount(), 2);
});

test('缓存最多保留 1000 条，先淘汰最早的译文', async () => {
    axios.post.mock.mockImplementation(async () => ({ data: { result: { response: '译文' } } }));
    for (let i = 0; i <= 1000; i++) await autoTranslate('Test ' + i);
    await autoTranslate('Test 1');
    assert.equal(axios.post.mock.callCount(), 1001);
    await autoTranslate('Test 0');
    assert.equal(axios.post.mock.callCount(), 1002);
});

test('Cloudflare 报错或返回空译文时保留原文，不切换服务', async () => {
    for (const data of [
        { success: false, errors: [{ code: 10000 }], result: { response: 'invalid' } },
        { success: true, result: { response: '   ' } }
    ]) {
        axios.post.mock.mockImplementation(async () => ({ status: 200, data }));
        assert.equal(await autoTranslate('Hello'), 'Hello');
    }
    assert.equal(axios.post.mock.callCount(), 2);
});

test('HTTP 错误按状态和错误码限流，不打印响应正文', async () => {
    axios.post.mock.mockImplementation(async () => {
        const data = { errors: [{ code: 10000, message: 'test-account test-token' }] };
        throw Object.assign(new Error('test-token'), { response: { status: 403, data } });
    });
    assert.equal(await translateToChinese('Hello'), null);
    assert.equal(await autoTranslate('Hello'), 'Hello');
    assert.equal(console.error.mock.callCount(), 1);
    const [log] = console.error.mock.calls[0].arguments;
    assert.match(log, /cloudflare.*HTTP 403 10000/);
    assert.doesNotMatch(log, /test-account|test-token/);
});
