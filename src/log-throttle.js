// 重复错误限流：同一个 key 在窗口期内只打印一次，下次打印时附带被抑制的次数。
// 用于定时拉取 / 翻译 / 重连等会按固定频率重复失败的地方，避免日志被同一条错误刷爆。

const DEFAULT_WINDOW_MS = 10 * 60_000;
const MAX_KEYS = 1000;

const entries = new Map();

export function logThrottled(key, message, { level = 'error', windowMs = DEFAULT_WINDOW_MS } = {}) {
    const now = Date.now();
    const entry = entries.get(key);

    if (entry && now - entry.lastLoggedAt < windowMs) {
        entry.suppressed++;
        return false;
    }

    const suffix = entry?.suppressed
        ? ` (同类错误在过去 ${Math.round((now - entry.lastLoggedAt) / 60_000)} 分钟内又出现 ${entry.suppressed} 次)`
        : '';

    if (!entry && entries.size >= MAX_KEYS) {
        entries.delete(entries.keys().next().value);
    }
    entries.set(key, { lastLoggedAt: now, suppressed: 0 });

    console[level](`${message}${suffix}`);
    return true;
}

export function errorSummary(err) {
    if (!err) return 'unknown error';
    return String(err.message || err).split('\n')[0].slice(0, 300);
}

export function resetLogThrottle() {
    entries.clear();
}
