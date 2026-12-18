import { autoTranslate } from '../src/translator.js';

/**
 * 翻译处理器 — 非中文消息交给 .env 中 TRANSLATE_PROVIDER 指定的服务翻译。
 */
export default async function (ctx) {
    if (ctx.text) ctx.text = await autoTranslate(ctx.text);
    return ctx;
}
