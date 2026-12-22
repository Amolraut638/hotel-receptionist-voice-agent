export interface Logger {
  info: (msg: string, meta?: Record<string, unknown>) => void;
  warn: (msg: string, meta?: Record<string, unknown>) => void;
  error: (msg: string, meta?: Record<string, unknown>) => void;
}

export function createLogger(silent = false): Logger {
  const write = (
    level: 'info' | 'warn' | 'error',
    msg: string,
    meta?: Record<string, unknown>,
  ): void => {
    if (silent) return;
    const entry = JSON.stringify({
      level,
      time: new Date().toISOString(),
      msg,
      ...meta,
    });
    if (level === 'error') {
      console.error(entry);
    } else {
      console.log(entry);
    }
  };

  return {
    info: (msg, meta) => {
      write('info', msg, meta);
    },
    warn: (msg, meta) => {
      write('warn', msg, meta);
    },
    error: (msg, meta) => {
      write('error', msg, meta);
    },
  };
}
