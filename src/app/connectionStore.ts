import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';

export type TlsMode = 'off' | 'require' | 'insecure';

export interface SavedConnection {
  id: string;
  name: string;
  host: string;
  port: number;
  user: string;
  tls: TlsMode;
  hasPassword: boolean;
}

export interface ConnectionInput {
  id?: string;
  name: string;
  host: string;
  port: number;
  user: string;
  tls: TlsMode;
  password?: string;
}

export interface SecretCodec {
  available: boolean;
  encrypt(value: string): Buffer;
  decrypt(value: Buffer): string;
}

interface StoredConnection {
  id: string;
  name: string;
  host: string;
  port: number;
  user: string;
  tls: TlsMode;
}

export function createConnectionStore(directory: string, codec: SecretCodec) {
  const connectionsPath = path.join(directory, 'connections.json');
  const secretsPath = path.join(directory, 'secrets.json');

  function readConnections(): StoredConnection[] {
    if (!fs.existsSync(connectionsPath)) return [];
    const parsed = JSON.parse(fs.readFileSync(connectionsPath, 'utf8')) as StoredConnection[];
    return Array.isArray(parsed) ? parsed : [];
  }

  function readSecrets(): Record<string, string> {
    if (!fs.existsSync(secretsPath)) return {};
    const parsed = JSON.parse(fs.readFileSync(secretsPath, 'utf8')) as Record<string, string>;
    return parsed && typeof parsed === 'object' ? parsed : {};
  }

  function writeConnections(connections: StoredConnection[]): void {
    fs.mkdirSync(directory, { recursive: true });
    fs.writeFileSync(connectionsPath, JSON.stringify(connections, null, 2));
  }

  function writeSecrets(secrets: Record<string, string>): void {
    fs.mkdirSync(directory, { recursive: true });
    fs.writeFileSync(secretsPath, JSON.stringify(secrets));
  }

  function toSaved(connection: StoredConnection, secrets: Record<string, string>): SavedConnection {
    return { ...connection, hasPassword: Boolean(secrets[connection.id]) };
  }

  return {
    list(): SavedConnection[] {
      const secrets = readSecrets();
      return readConnections().map((connection) => toSaved(connection, secrets));
    },
    password(id: string): string | undefined {
      const encoded = readSecrets()[id];
      if (!encoded) return undefined;
      return codec.decrypt(Buffer.from(encoded, 'base64'));
    },
    save(input: ConnectionInput): SavedConnection {
      const name = input.name.trim();
      const host = input.host.trim();
      const user = input.user.trim();
      if (!name) throw new Error('请填写名称');
      if (!host) throw new Error('请填写主机');
      if (!user) throw new Error('请填写用户名');
      if (!Number.isInteger(input.port) || input.port < 1 || input.port > 65535) throw new Error('端口需要在 1 到 65535 之间');
      const connections = readConnections();
      const secrets = readSecrets();
      const id = input.id ?? randomUUID();
      const previous = connections.find((connection) => connection.id === id);
      if (connections.some((connection) => connection.id !== id && connection.name === name)) {
        throw new Error('名称已存在');
      }
      const password = input.password ?? '';
      if (!previous && !password) throw new Error('请填写密码');
      if (password) {
        if (codec.available) secrets[id] = codec.encrypt(password).toString('base64');
        else delete secrets[id];
      }
      const stored: StoredConnection = { id, name, host, port: input.port, user, tls: input.tls };
      writeConnections([...connections.filter((connection) => connection.id !== id), stored]);
      writeSecrets(secrets);
      return toSaved(stored, secrets);
    },
    delete(id: string): void {
      writeConnections(readConnections().filter((connection) => connection.id !== id));
      const secrets = readSecrets();
      delete secrets[id];
      writeSecrets(secrets);
    },
  };
}
