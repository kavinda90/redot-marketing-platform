// The "Read the website" button. A plain form POST with no fields.
import type { NextRequest } from 'next/server';
import { redirectTo } from '../../../../../auth/http';
import { settings } from '../../../../../auth/provider';
import { SESSION_COOKIE, checkRole } from '../../../../../auth/session';
import { readClient } from '../../../../../clients/save';
import { requestIntake } from '../../../../../intake-queue';

const reply = (status: number, message: string) =>
  Response.json({ message }, { status, headers: { 'cache-control': 'no-store' } });
const FAILED = 'The database did not answer. Go back and try again.';

export async function POST(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const config = settings();
  if (!config || request.headers.get('origin') !== config.appUrl.origin) return reply(403, 'This request was refused.');
  const id = (await params).id.toLowerCase();
  try {
    const person = await checkRole(request.cookies.get(SESSION_COOKIE)?.value ?? '', 'approver');
    if (person === 'forbidden') return reply(403, 'Your role does not allow that.');
    if (person === 'signed_out') return reply(401, 'You are signed out.');
    if (!(await readClient(id))) return reply(404, 'There is no such client.');
    await requestIntake(id);
  } catch {
    console.error('read website: the job was not queued');
    return reply(503, FAILED);
  }
  return redirectTo(`/clients/${id}`, config);
}
