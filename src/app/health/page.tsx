import { connection } from 'next/server';
import { getHealth } from '../../health';

export default async function HealthPage() {
  await connection(); // rendered for each request, never at build time
  const { app, database, worker } = await getHealth();
  return (
    <main>
      <h1>Health</h1>
      <table>
        <tbody>
          {Object.entries({ App: app, Database: database, Worker: worker }).map(([name, status]) => (
            <tr key={name}>
              <th scope="row">{name}</th>
              <td>{status}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </main>
  );
}
