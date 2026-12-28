// Adds, changes and deactivates staff, including the first owner. Runs on the web login.
// The database writes the audit row and ends sessions.
import { existsSync } from 'node:fs';
import { parseArgs } from 'node:util';
import { open } from '../src/db';
import { ROLES, isEmail, refusal } from '../src/staff';

const USAGE = `Usage: npm run staff -- <command> --email <address> [--name <name>] [--role <role>]
  add         --email --name --role   add a person
  role        --email --role          change their role
  deactivate  --email                 stop them signing in, and sign them out
  activate    --email                 let them sign in again
  unlink      --email                 forget their Zoho account, and sign them out
Roles: owner, approver, viewer`;

const COMMANDS = ['add', 'role', 'deactivate', 'activate', 'unlink'];

async function main() {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: { email: { type: 'string' }, name: { type: 'string' }, role: { type: 'string' } },
  });
  const [command = ''] = positionals;
  const email = (values.email ?? '').trim().toLowerCase();
  const name = (values.name ?? '').trim();
  const role = values.role ?? '';
  if (positionals.length !== 1 || !COMMANDS.includes(command)) throw new Error(USAGE);
  if (!isEmail(email)) throw new Error('--email must be an email address.');
  if ((command === 'add' || command === 'role') && !ROLES.includes(role)) {
    throw new Error(`--role must be one of: ${ROLES.join(', ')}.`);
  }
  if (command === 'add' && !name) throw new Error('--name is required.');

  if (existsSync('.env')) process.loadEnvFile('.env');
  const client = await open('web');
  try {
    if (command === 'add') {
      const { count } = await client.users.createMany({ data: [{ email, name, role }], skipDuplicates: true });
      if (!count) throw new Error('That email has already been added.');
    } else {
      const data = {
        role: { role },
        deactivate: { active: false },
        activate: { active: true },
        unlink: { auth_issuer: null, auth_subject: null },
      }[command as 'role' | 'deactivate' | 'activate' | 'unlink'];
      const { count } = await client.users.updateMany({ where: { email }, data });
      if (!count) throw new Error('No person has that email.');
    }
    console.log('Done.');
  } catch (error) {
    if (refusal(error) !== 'last_owner') throw error;
    throw new Error('There must be at least one active owner. Nothing was changed.');
  } finally {
    await client.$disconnect();
  }
}

main().catch((error: Error) => {
  console.error(error.message);
  process.exitCode = 1;
});
