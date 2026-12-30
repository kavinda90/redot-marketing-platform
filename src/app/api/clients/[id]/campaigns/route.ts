// The "Start planning" button on the client page. A plain form POST with one field.
import type { NextRequest } from 'next/server';
import { redirectTo } from '../../../../../auth/http';
import { checkRole } from '../../../../../auth/session';
import { UNSTARTED, readPress, startCampaign } from '../../../../../clients/planning';
import { UUID } from '../../../../../clients/plans';
import { readClient } from '../../../../../clients/save';
import { queuePlanning } from '../../../../../planning-queue';
import { refusal } from '../../../../refusal';

const ALL = { href: '/clients', label: 'All clients' };

// Nothing here logs a database error, which can quote client data.
export async function POST(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const id = (await params).id.toLowerCase();
  // Only a UUID goes into a link.
  let back = UUID.test(id) ? { href: `/clients/${id}`, label: 'Back to the client' } : ALL;
  const press = await readPress(request, ['request'], back, (token) => checkRole(token, 'approver'));
  if ('refused' in press) return press.refused;
  const requestId = press.fields.request.toLowerCase();
  try {
    if (!(await readClient(id))) return refusal(404, 'There is no such client.', ALL);
    const started = await startCampaign(id, press.person.id, requestId);
    if (started.result === 'forbidden') return refusal(403, 'Your role does not allow that.', back);
    if (started.result === 'client') return redirectTo(`/clients/${id}`, press.config);
    const path = `/clients/${id}/campaigns/${started.campaignId}`;
    // The campaign is saved, and the client page no longer has the button.
    back = { href: path, label: 'Back to the campaign' };
    if (started.queue) await queuePlanning(id, started.campaignId, requestId);
    return redirectTo(path, press.config);
  } catch {
    console.error('start planning: the request was not finished');
    return refusal(503, UNSTARTED, back);
  }
}
