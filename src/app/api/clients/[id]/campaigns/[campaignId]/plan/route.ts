// "Start planning" and "Plan again" on the campaign page. A plain form POST with two fields.
import type { NextRequest } from 'next/server';
import { redirectTo } from '../../../../../../../auth/http';
import { checkRole } from '../../../../../../../auth/session';
import { UNSTARTED, readPress, requestPlanning } from '../../../../../../../clients/planning';
import { UUID } from '../../../../../../../clients/plans';
import { readClient } from '../../../../../../../clients/save';
import { queuePlanning } from '../../../../../../../planning-queue';
import { refusal } from '../../../../../../refusal';

const ALL = { href: '/clients', label: 'All clients' };

// Nothing here logs a database error, which can quote client data.
export async function POST(request: NextRequest, { params }: { params: Promise<{ id: string; campaignId: string }> }) {
  const found = await params;
  const id = found.id.toLowerCase();
  const campaignId = found.campaignId.toLowerCase();
  // Only a UUID goes into a link.
  let back = UUID.test(id) ? { href: `/clients/${id}`, label: 'Back to the client' } : ALL;
  const press = await readPress(request, ['request', 'version'], back, (token) => checkRole(token, 'approver'));
  if ('refused' in press) return press.refused;
  const requestId = press.fields.request.toLowerCase();
  try {
    if (!(await readClient(id))) return refusal(404, 'There is no such client.', ALL);
    const asked = await requestPlanning(id, campaignId, press.person.id, Number(press.fields.version), requestId);
    if (asked.result === 'missing') return refusal(404, 'This client has no such campaign.', back, 'Campaign not found');
    if (asked.result === 'forbidden') return refusal(403, 'Your role does not allow that.', back);
    const path = `/clients/${id}/campaigns/${campaignId}`;
    back = { href: path, label: 'Back to the campaign' };
    if (asked.result === 'queue') await queuePlanning(id, campaignId, requestId);
    return redirectTo(path, press.config);
  } catch {
    console.error('plan again: the request was not finished');
    return refusal(503, UNSTARTED, back);
  }
}
