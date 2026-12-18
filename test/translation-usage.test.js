import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { TranslationUsage, GEMMA_4_26B, GLM_FLASH } from '../src/translation-usage.js';

const usage = { prompt_tokens: 100, completion_tokens: 60, total_tokens: 160 };
const day = new Date('2026-12-18T23:59:59Z');

function temporaryFile(t) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tg-monitor-usage-'));
    t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
    return path.join(dir, 'usage.json');
}

test('按 UTC 日累计，重启后继续统计，GLM 按输入和输出分别估算 Neurons', t => {
    const file = temporaryFile(t);
    const first = new TranslationUsage(file);
    assert.deepEqual(first.read(), []);
    first.record('cloudflare', GLM_FLASH, usage, day);
    const next = new TranslationUsage(file);
    next.record('cloudflare', GLM_FLASH, { input_tokens: 100, output_tokens: 60 }, day);
    next.record('cloudflare', GLM_FLASH, usage, new Date('2026-12-19T00:00:00Z'));
    const rows = next.read();
    assert.equal(rows.length, 2);
    assert.deepEqual(rows[0], {
        date: '2026-12-18', provider: 'cloudflare', model: GLM_FLASH, requests: 2,
        inputTokens: 200, outputTokens: 120, missingUsage: 0, estimatedNeurons: 5.468
    });
    assert.equal(rows[1].date, '2026-12-19');
    assert.equal(rows[1].estimatedNeurons, 2.734);
    assert.equal(fs.statSync(file).mode & 0o777, 0o600);
});

test('服务和模型分开统计，缺失用量不当成零，未知模型不套用 GLM 费率', t => {
    const stats = new TranslationUsage(temporaryFile(t));
    stats.record('cloudflare', GLM_FLASH, undefined, day);
    stats.record('cloudflare', GLM_FLASH, { prompt_tokens: 1, completion_tokens: -2 }, day);
    stats.record('cloudflare', 'another-model', usage, day);
    stats.record('deepseek', GLM_FLASH, usage, day);
    const rows = stats.read();
    assert.equal(rows.length, 3);
    assert.equal(rows[0].missingUsage, 2);
    assert.equal(rows[1].outputTokens, 60);
    assert.equal(rows[2].inputTokens, 100);
    assert(rows.every(row => row.estimatedNeurons === undefined));
});

test('优先累加 Cloudflare API 实报的 usage.neurons', t => {
    const stats = new TranslationUsage(temporaryFile(t));
    stats.record('cloudflare', GEMMA_4_26B, { prompt_tokens: 131, completion_tokens: 37, neurons: 2.2 }, day);
    stats.record('cloudflare', GEMMA_4_26B, { prompt_tokens: 186, completion_tokens: 99, neurons: 4.3 }, day);
    const [row] = stats.read();
    assert.equal(row.model, GEMMA_4_26B);
    assert.equal(row.inputTokens, 317);
    assert.equal(row.outputTokens, 136);
    assert.equal(row.estimatedNeurons, 6.5);
});

test('只保留最近 30 个 UTC 日的用量', t => {
    const stats = new TranslationUsage(temporaryFile(t));
    stats.record('cloudflare', GLM_FLASH, usage, new Date('2026-11-18'));
    stats.record('cloudflare', GLM_FLASH, usage, new Date('2026-11-19'));
    stats.record('cloudflare', GLM_FLASH, usage, day);
    assert.deepEqual(stats.read().map(row => row.date), ['2026-11-19', '2026-12-18']);
});

test('统计文件异常时保留原文件，警告限流且不抛出错误', t => {
    const file = temporaryFile(t);
    fs.writeFileSync(file, '{invalid');
    const stats = new TranslationUsage(file);
    const warn = t.mock.method(console, 'warn', () => {});
    stats.record('cloudflare', GLM_FLASH, usage, day);
    stats.record('cloudflare', GLM_FLASH, usage, day);
    assert.equal(warn.mock.callCount(), 1);
    assert.equal(fs.readFileSync(file, 'utf8'), '{invalid');
});
