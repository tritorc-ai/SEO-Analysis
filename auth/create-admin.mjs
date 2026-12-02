// Creates the first administrator with a one-time temporary password (printed once, never stored in clear text).
//   node --env-file=/etc/tritorc/auth.env create-admin.mjs [login]          default login: admin
//   node --env-file=/etc/tritorc/auth.env create-admin.mjs admin --reset    new temporary password for an existing account
import crypto from 'node:crypto';
import { promisify } from 'node:util';
import { MongoClient } from 'mongodb';

const scrypt = promisify(crypto.scrypt);
const login = (process.argv[2] && !process.argv[2].startsWith('--') ? process.argv[2] : 'admin').toLowerCase();
const reset = process.argv.includes('--reset');
const ALPHA = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnpqrstuvwxyz23456789';
const temp = Array.from({ length: 12 }, () => ALPHA[crypto.randomInt(ALPHA.length)]).join('');
const salt = crypto.randomBytes(16);
const key = await scrypt(temp, salt, 64, { N: 16384, r: 8, p: 1, maxmem: 64 * 1024 * 1024 });
const passwordHash = `s1$${salt.toString('base64')}$${key.toString('base64')}`;

const client = new MongoClient(process.env.MONGODB_URI, { serverSelectionTimeoutMS: 8000 });
await client.connect();
const users = client.db(process.env.AUTH_DB || 'tritorc_auth').collection('users');
await users.createIndex({ login: 1 }, { unique: true });
const existing = await users.findOne({ login });
if (existing && !reset) { console.error(`"${login}" already exists. Use --reset to give it a new temporary password.`); process.exit(1); }
if (existing) await users.updateOne({ login }, { $set: { passwordHash, mustChange: true, active: true } });
else await users.insertOne({ login, name: 'Administrator', designation: 'Administrator', role: 'admin', sites: ['seo', 'social'], active: true, mustChange: true, passwordHash, createdAt: new Date(), createdBy: 'setup' });
console.log(`\nAdmin login:        ${login}\nTemporary password: ${temp}\n(it works once: you will be asked to choose your own password at first sign-in)\n`);
await client.close();
