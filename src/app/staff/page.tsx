import { requireRole } from '../../auth/session';
import { ROLES, listStaff } from '../../staff';
import { Notice, Panel } from '../parts';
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

function RoleSelect({ current, label }: { current: string; label?: string }) {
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
      {Object.hasOwn(MESSAGES, message) && <Notice wrong={message !== 'saved'}>{MESSAGES[message]}</Notice>}
      <div className="columns">
        <div className="todo-column">
          <Panel title="Add a person">
            <form method="post" action="/staff/change" className="form">
              <input type="hidden" name="change" value="add" />
              <div className="field">
                <label>
                  Name
                  <input name="name" required maxLength={100} />
                </label>
              </div>
              <div className="field">
                <label>
                  Email
                  <input type="email" name="email" required />
                </label>
              </div>
              <div className="field">
                <label>
                  Role
                  <RoleSelect current="viewer" />
                </label>
              </div>
              <button type="submit" className="button primary">
                Add person
              </button>
            </form>
          </Panel>
        </div>
        <div className="record-column">
          <h2>Everyone</h2>
          <ul className="rows">
            {staff.map((person) => (
              <li key={person.id}>
                <p>
                  <strong>{person.name}</strong> <span>{person.email}</span>{' '}
                  <span className="small">
                    {person.role}, {person.active ? 'active' : 'inactive'}
                  </span>
                </p>
                <div className="changes">
                  <form method="post" action="/staff/change" className="form">
                    <input type="hidden" name="change" value="role" />
                    <input type="hidden" name="id" value={person.id} />
                    <label>
                      Role <RoleSelect current={person.role} label={`Role of ${person.email}`} />
                    </label>
                    <button type="submit" aria-label={`Change role of ${person.email}`}>
                      Change role
                    </button>
                  </form>
                  <form method="post" action="/staff/change" className="form">
                    <input type="hidden" name="change" value="active" />
                    <input type="hidden" name="id" value={person.id} />
                    <input type="hidden" name="active" value={String(!person.active)} />
                    <button type="submit" aria-label={`${person.active ? 'Deactivate' : 'Reactivate'} ${person.email}`}>
                      {person.active ? 'Deactivate' : 'Reactivate'}
                    </button>
                  </form>
                </div>
              </li>
            ))}
          </ul>
        </div>
      </div>
    </Shell>
  );
}
