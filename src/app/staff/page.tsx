import Link from 'next/link';
import { requireRole } from '../../auth/session';
import { ROLES, listStaff } from '../../staff';
import { Shell } from '../shell';

// The only messages shown. The address picks one by its code and can add nothing.
const MESSAGES: Record<string, string> = {
  saved: 'Saved.',
  name: 'Enter a name of up to 100 characters. Nothing was changed.',
  email: 'Enter a valid email address. Nothing was changed.',
  domain: 'The email must be a work address. Nothing was changed.',
  role: 'Choose a role from the list. Nothing was changed.',
  person: 'That person was not found. Nothing was changed.',
  action: 'That change is not known. Nothing was changed.',
  exists: 'That email has already been added. Nothing was changed.',
  last_owner: 'There must be at least one active owner. Nothing was changed.',
};

function RoleSelect({ current, label }: { current: string; label: string }) {
  return (
    <select name="role" defaultValue={current} aria-label={label}>
      {ROLES.map((role) => (
        <option key={role} value={role}>
          {role}
        </option>
      ))}
    </select>
  );
}

export default async function StaffPage({ searchParams }: { searchParams: Promise<{ message?: string }> }) {
  const person = await requireRole('owner');
  const { message = '' } = await searchParams;
  const staff = await listStaff();
  return (
    <Shell person={person} current="/staff">
      <h1>Staff</h1>
      <p>
        <Link href="/">Home</Link>
      </p>
      {Object.hasOwn(MESSAGES, message) && <p role="alert">{MESSAGES[message]}</p>}

      <h2>Add a person</h2>
      <form method="post" action="/staff/change">
        <input type="hidden" name="change" value="add" />
        <label>
          Name <input name="name" required maxLength={100} />
        </label>{' '}
        <label>
          Email <input type="email" name="email" required />
        </label>{' '}
        <RoleSelect current="viewer" label="Role" />{' '}
        <button type="submit">Add</button>
      </form>

      <h2>Everyone</h2>
      <ul>
        {staff.map((person) => (
          <li key={person.id}>
            {person.name}, {person.email}, {person.role}, {person.active ? 'active' : 'inactive'}
            <form method="post" action="/staff/change">
              <input type="hidden" name="change" value="role" />
              <input type="hidden" name="id" value={person.id} />
              <RoleSelect current={person.role} label={`Role of ${person.email}`} />{' '}
              <button type="submit">Change role</button>
            </form>
            <form method="post" action="/staff/change">
              <input type="hidden" name="change" value="active" />
              <input type="hidden" name="id" value={person.id} />
              <input type="hidden" name="active" value={String(!person.active)} />
              <button type="submit">{person.active ? 'Deactivate' : 'Reactivate'}</button>
            </form>
          </li>
        ))}
      </ul>
    </Shell>
  );
}
