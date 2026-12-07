import { logThrottled } from './src/log-throttle.js';
import { startMonitor, stopMonitor } from './src/monitor.js';

const shutdown = async (signal) => {
    console.log(`\n${signal} received, shutting down...`);
    await stopMonitor();
    process.exit(0);
};

process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));

process.on('uncaughtException', async (err) => {
    console.error('uncaught exception:', err);
    await stopMonitor();
    process.exit(1);
});

process.on('unhandledRejection', (reason) => {
    console.error('unhandled promise rejection:', reason);
});

// Node 默认已经会把 warning 打到 stderr，这里只补一行摘要（不打印堆栈），同类 warning 每小时最多一次
process.on('warning', (warning) => {
    const text = `${warning.name}: ${warning.message}`;
    logThrottled(`warning:${text}`, text, { level: 'warn', windowMs: 60 * 60_000 });
});

startMonitor().catch(err => {
    console.error('startup failed:', err);
    process.exit(1);
});
