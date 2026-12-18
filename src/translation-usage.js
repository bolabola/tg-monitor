import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { logThrottled } from './log-throttle.js';

export const GLM_FLASH = '@cf/zai-org/glm-4.7-flash';
export const GEMMA_4_26B = '@cf/google/gemma-4-26b-a4b-it';
const USAGE_FILE = fileURLToPath(new URL('../.translation-usage.json', import.meta.url));
const DAY_MS = 86_400_000;

// 单进程按 UTC 日汇总，仅保存统计数字和服务、模型名。
export class TranslationUsage {
    constructor(file = USAGE_FILE) {
        this.file = file;
    }

    read() {
        try {
            return JSON.parse(fs.readFileSync(this.file, 'utf8'));
        } catch (err) {
            if (err.code === 'ENOENT') return [];
            throw err;
        }
    }

    record(provider, model, usage, now = new Date()) {
        try {
            const date = now.toISOString().slice(0, 10);
            const firstDay = new Date(now.getTime() - 29 * DAY_MS).toISOString().slice(0, 10);
            const rows = this.read().filter(row => row.date >= firstDay);
            let row = rows.find(r => r.date === date && r.provider === provider && r.model === model);
            if (!row) {
                row = { date, provider, model, requests: 0, inputTokens: 0, outputTokens: 0, missingUsage: 0 };
                rows.push(row);
            }

            row.requests++;
            const input = usage?.prompt_tokens ?? usage?.input_tokens;
            const output = usage?.completion_tokens ?? usage?.output_tokens;
            const neurons = usage?.neurons;
            if (Number.isSafeInteger(input) && input >= 0 && Number.isSafeInteger(output) && output >= 0) {
                row.inputTokens += input;
                row.outputTokens += output;
                if (provider === 'cloudflare' && typeof neurons === 'number' && Number.isFinite(neurons) && neurons >= 0) {
                    row.estimatedNeurons = (row.estimatedNeurons || 0) + neurons;
                } else if (provider === 'cloudflare' && model === GLM_FLASH) {
                    // https://developers.cloudflare.com/workers-ai/platform/pricing/
                    row.estimatedNeurons = (row.inputTokens * 5500 + row.outputTokens * 36400) / 1_000_000;
                }
            } else {
                row.missingUsage++;
            }

            const tmp = this.file + '.tmp';
            fs.writeFileSync(tmp, JSON.stringify(rows, null, 2), { mode: 0o600 });
            fs.renameSync(tmp, this.file);
        } catch (err) {
            logThrottled('translate:usage', `⚠️ 翻译用量统计失败 (${err.code || err.name})`, { level: 'warn' });
        }
    }
}

export const translationUsage = new TranslationUsage();

if (import.meta.main) {
    const records = translationUsage.read();
    if (records.length) {
        console.table(records.map(row => ({
            '日期 (UTC)': row.date,
            '服务': row.provider,
            '模型': row.model,
            '请求': row.requests,
            '输入 Token': row.inputTokens,
            '输出 Token': row.outputTokens,
            '预估 Neurons': row.estimatedNeurons?.toFixed(4) ?? '—',
            '缺少用量': row.missingUsage
        })));
    } else {
        console.log('暂无翻译用量记录');
    }
}
