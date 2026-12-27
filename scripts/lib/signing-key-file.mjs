// Where the owner's signing key for updates is, unless another file is named. Outside every repo.
import os from 'node:os';
import path from 'node:path';

export const signingKeyFile = () => path.join(os.homedir(), '.ludyn-next-signing', 'update-key.pem');
