export function createLogger({ stream = process.stdout, clock = () => new Date(), silent = false } = {}) {
  const write = (level, fields) => {
    if (silent) return;
    const record = { ts: clock().toISOString(), level, ...fields };
    try {
      stream.write(`${JSON.stringify(record)}\n`);
    } catch {
      // 日志写入失败不影响业务请求
    }
  };
  return {
    info: (fields) => write('info', fields),
    warn: (fields) => write('warn', fields),
    error: (fields) => write('error', fields),
  };
}
