import fs from 'node:fs';
import path from 'node:path';

export function appendRequestRecord(
  filePath: string,
  type: string,
  data: Record<string, unknown>,
): void {
  const dir = path.dirname(filePath);
  if (dir !== '.' && !fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
  }

  const line = JSON.stringify({
    at: new Date().toISOString(),
    type,
    ...data,
  });

  fs.appendFileSync(filePath, `${line}\n`, 'utf8');
}
