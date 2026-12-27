import { existsSync } from 'node:fs';
import path from 'node:path';

/** The embedding model's files: <dir>/model_int8.onnx (or <dir>/onnx/model_int8.onnx) and the tokenizer files. */
export function modelFiles(dir: string) {
  const model = [path.join(dir, 'model_int8.onnx'), path.join(dir, 'onnx', 'model_int8.onnx')].find((file) => existsSync(file));
  const tokenizer = path.join(dir, 'tokenizer.json');
  const config = path.join(dir, 'tokenizer_config.json');
  return model && existsSync(tokenizer) && existsSync(config) ? { model, tokenizer, config } : null;
}
