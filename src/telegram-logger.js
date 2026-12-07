import { Logger, LogLevel } from 'telegram/extensions/Logger.js';
import { logThrottled } from './log-throttle.js';

// gramjs 在网络抖动（ETIMEDOUT / Not connected / TIMEOUT）时会通过
// `if (this._log.canSend(LEVEL)) console.error(err)` 直接打印完整错误对象和堆栈，
// 每次十几行。这里让 canSend 恒为 false 以屏蔽这些堆栈转储，
// 同时保留 gramjs 自身的 warn / error 文本消息，改为单行并按内容限流。
const PRINTED_LEVELS = new Set([LogLevel.ERROR, LogLevel.WARN]);

export class QuietTelegramLogger extends Logger {
    constructor() {
        super(LogLevel.WARN);
    }

    canSend() {
        return false;
    }

    _log(level, message) {
        if (!PRINTED_LEVELS.has(level)) return;
        const text = `[gramjs] ${level.toUpperCase()} ${message}`;
        logThrottled(`gramjs:${text}`, text, {
            level: level === LogLevel.ERROR ? 'error' : 'warn',
            windowMs: 60_000
        });
    }
}
