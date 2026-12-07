module.exports = {
    apps: [
        {
            name: 'tg-monitor',
            script: 'app.js',
            watch: false,
            // 正常 RSS 约 130-200M；这里只作为兜底
            max_memory_restart: '500M',
            restart_delay: 5000,
            max_restarts: 50,
            autorestart: true,
            log_date_format: 'YYYY-MM-DD HH:mm:ss',
            env: {
                NODE_ENV: 'production',
                // 媒体转发会反复分配/释放大块 Buffer（图片/视频最大 50MB）。glibc 默认的
                // 动态 mmap 阈值会在释放一次大块后上调，之后的大 Buffer 改走 brk 主堆，
                // free 后无法归还系统，RSS 被碎片撑到 300M 触发重启（实测 malloc_trim
                // 可回收约 100M，JS heap 仅 ~35M，并非泄漏）。固定阈值让 >=128KB 的分配
                // 始终走 mmap 并在释放时立即归还，同时更积极地 trim 主堆顶部。
                MALLOC_MMAP_THRESHOLD_: '131072',
                MALLOC_TRIM_THRESHOLD_: '1048576'
            }
        }
    ]
};
