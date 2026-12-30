import Link from 'next/link';
import { notFound } from 'next/navigation';
import { requireRole } from '../../../../../auth/session';
import { fromCents } from '../../../../../clients/money';
import { readObjections, type Reading } from '../../../../../clients/objections';
import { isPlan, readCampaign, type CampaignPlan } from '../../../../../clients/plans';
import { planningStatus, type PlanningStatus } from '../../../../../planning-queue';
import { Panel } from '../../../../parts';
import { Shell } from '../../../../shell';
import { StartPlanning } from '../../../../start-planning';
import { DecisionForm } from './form';

const CHANNELS: Record<string, string> = {
  facebook: 'Facebook',
  instagram: 'Instagram',
  blog: 'Blog',
  email: 'Email',
  meta_ads: 'Meta ads',
};
const capital = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);

const longDate = (date: Date, timeZone = 'UTC') =>
  new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'long', year: 'numeric', timeZone }).format(date);
const day = (iso: string) => longDate(new Date(`${iso}T00:00:00Z`));

/** `description` is the first answer; the others are in small text. */
function Records({ rows }: { rows: [term: string, description: string, ...more: string[]][] }) {
  return (
    <dl className="record wide-record">
      {rows.map(([term, description, ...more], index) => (
        <div key={index}>
          <dt>{term}</dt>
          <dd>{description}</dd>
          {more.map((text, at) => (
            <dd key={at} className="small">
              {text}
            </dd>
          ))}
        </div>
      ))}
    </dl>
  );
}

function Objections({ version, reading, canDecide }: { version: number; reading: Reading | null; canDecide: boolean }) {
  if (!reading) {
    return (
      <p>
        {`The critic's objections could not be read, so there may be some that are not shown here.${canDecide ? ' You can still decide.' : ''}`}
      </p>
    );
  }
  const { read, objections } = reading;
  if (objections.length === 0) {
    return (
      <p>
        {read === 'version'
          ? `The critic read version ${version} and raised no objections.`
          : `The critic read the draft of version ${version} and raised no objections. The plan on this page was written after that, because the automatic checks found a problem, and the critic has not read it.`}
      </p>
    );
  }
  return (
    <>
      <p>{`The critic read the draft of version ${version}. The plan on this page was written after that, and the critic has not read it. Check each point against the plan.`}</p>
      <ul className="rows">
        {objections.map(({ problem, brief_section }, index) => (
          <li key={index}>
            {problem} <span className="small block">About: {capital(brief_section)}</span>
          </li>
        ))}
      </ul>
    </>
  );
}

function Plan({ plan, currency }: { plan: CampaignPlan; currency: string }) {
  const money = (cents: number) => `${currency} ${fromCents(cents)}`;
  const calendar = [...plan.calendar].sort((a, b) => a.date.localeCompare(b.date));
  return (
    <>
      <h2 id="summary">Summary</h2>
      <p>{plan.summary}</p>
      <h2>Target</h2>
      <Records
        rows={[
          [
            plan.target.metric,
            `${plan.target.low} to ${plan.target.high}`,
            plan.target.reasoning,
            `Confidence: ${plan.target.confidence}`,
          ],
        ]}
      />
      <h2>Budget</h2>
      <Records
        rows={[
          ...plan.channels.map((c): [string, string, string, string] => [CHANNELS[c.channel]!, money(c.ads_cents), c.role, c.metric]),
          ['Total', money(plan.total_ads_cents)],
        ]}
      />
      <h2>Themes</h2>
      {plan.themes.map((theme, index) => (
        <section key={index}>
          <h3>{theme.name}</h3>
          <Records
            rows={[
              ['Message', theme.message],
              ['Who it is for', theme.audience],
              ['Why', theme.why],
            ]}
          />
        </section>
      ))}
      <h2>Channels left out</h2>
      {plan.channels_left_out?.length ? (
        <Records rows={plan.channels_left_out.map((c) => [CHANNELS[c.channel]!, c.why])} />
      ) : (
        <p>None.</p>
      )}
      <h2>Calendar</h2>
      {calendar.map((entry, index) => (
        <section key={index}>
          <h3>
            {day(entry.date)}, {CHANNELS[entry.channel]}
          </h3>
          <Records
            rows={[
              ['Theme', entry.theme],
              ['Format', entry.format],
              ['Idea', entry.idea],
              ['Call to action', entry.call_to_action],
              ...(entry.needs_from_client ? [['Needed from the client', entry.needs_from_client] as [string, string]] : []),
            ]}
          />
        </section>
      ))}
      <h2>Evidence</h2>
      <Records
        rows={plan.evidence.map(({ claim, basis, url }) => [
          claim,
          `${basis === 'client' ? 'From the client' : basis === 'source' ? 'From a source' : 'Assumption, not checked'}${url ? `: ${url}` : ''}`,
        ])}
      />
      <h2>Risks</h2>
      <ul className="rows">
        {plan.risks.map((risk, index) => (
          <li key={index}>{risk}</li>
        ))}
      </ul>
      <h2>Stop or change if</h2>
      <Records rows={plan.stop_or_change_if.map((s) => [day(s.check_on), s.condition, s.then])} />
    </>
  );
}

type Status = PlanningStatus | { state: 'unknown' } | undefined;

const SENTENCES = {
  waiting: 'Planning is waiting to start. Reload this page to see the result.',
  running: 'Planning is running. It can take several minutes. Reload this page to see the result.',
  finished: 'Planning has finished. Reload this page to see the plan.',
  unknown: 'The planning status is unknown, because the job queue did not answer.',
};

/** The status in words and, when this person can ask for planning now, the button. */
function Planning({
  title,
  status,
  idle,
  action,
  label,
  version,
  approver,
}: {
  title: string;
  status: Status;
  idle: string;
  action: string;
  label: string;
  version: number;
  approver: boolean;
}) {
  const button = approver && (!status || status.state === 'failed' || status.state === 'unknown');
  return (
    <Panel title={title} todo={button}>
      {status?.state === 'failed' ? (
        <p className="wrong">{`Planning failed: ${status.reason}.`}</p>
      ) : (
        <p>{status && status.state !== 'earlier' ? SENTENCES[status.state] : idle}</p>
      )}
      {button && <StartPlanning action={action} label={label} version={version} />}
    </Panel>
  );
}

export default async function PlanPage({ params }: { params: Promise<{ id: string; campaignId: string }> }) {
  const person = await requireRole('viewer');
  const { id, campaignId } = await params;
  const campaign = await readCampaign(id, campaignId);
  if (!campaign) notFound();
  const { client, plans } = campaign;
  const [newest, ...earlier] = plans;
  const top = (
    <>
      <p>
        <Link href={`/clients/${id}`}>{client.name}</Link>
      </p>
      <h1>{campaign.name}</h1>
    </>
  );
  const approver = person.role !== 'viewer';
  // Planning can be asked for: the campaign has no plan, or its newest one was sent back.
  const due = campaign.status === 'planning' && (!newest || newest.state === 'sent back');
  // The rest of the page works without the queue.
  const status: Status = due
    ? await planningStatus(id, campaignId, newest?.decided_at).catch(() => ({ state: 'unknown' as const }))
    : undefined;
  const planning = { status, approver, action: `/api/clients/${id}/campaigns/${campaignId}/plan` };
  if (!newest) {
    return (
      <Shell person={person} current="/clients">
        {top}
        {due ? (
          <div className="columns">
            <div className="todo-column">
              <Planning
                {...planning}
                title="Planning"
                idle={`Planning has not started yet.${approver ? '' : ' An approver or owner can start it.'}`}
                label="Start planning"
                version={0}
              />
            </div>
            <div className="record-column">
              <p>No plan yet.</p>
            </div>
          </div>
        ) : (
          <p>No plan yet.</p>
        )}
      </Shell>
    );
  }

  const plan = isPlan(newest.data) ? newest.data : null;
  const waiting = newest.state === 'waiting for a decision';
  const open = waiting && campaign.status === 'planning';
  const canDecide = open && approver;
  const today = new Intl.DateTimeFormat('en-CA', { timeZone: client.timezone }).format(new Date());
  const reading = await readObjections(id, newest.id);
  const decidedOn = (at: Date | null) => (at ? longDate(at, client.timezone) : '');

  return (
    <Shell person={person} current="/clients">
      {top}
      <p className="small">
        Version {newest.version}, {newest.state}.{plan && ` ${day(plan.starts_on)} to ${day(plan.ends_on)}.`}
      </p>
      <div className="columns">
        <div className="todo-column">
          {due && (
            <Planning
              {...planning}
              title="Next version"
              idle="The next version starts when an approver or owner asks for it."
              label="Plan again"
              version={newest.version}
            />
          )}
          <Panel title="Critic's objections">
            <Objections version={newest.version} reading={reading} canDecide={canDecide} />
          </Panel>
          <Panel title={canDecide ? 'Your decision' : 'Decision'} todo={canDecide}>
            {plan && (
              <p className="jump">
                <a href="#summary">Read the plan</a>
              </p>
            )}
            {waiting && plan && plan.starts_on < today && (
              <p>
                {`This plan starts on ${day(plan.starts_on)}, which has passed.${canDecide ? ' You can still approve it.' : ''}`}
              </p>
            )}
            {canDecide && <DecisionForm key={newest.id} clientId={id} campaignId={campaignId} planId={newest.id} damaged={!plan} />}
            {open && !approver && <p>Waiting for an approver or owner to decide.</p>}
            {waiting && !open && <p>This campaign is no longer being planned, so this plan cannot be decided.</p>}
            {!waiting && (
              <>
                <p>
                  {capital(newest.state)} by {newest.decidedBy} on {decidedOn(newest.decided_at)}.
                </p>
                {newest.note && <p className="post">{newest.note}</p>}
                {newest.state === 'rejected' && <p>This campaign has ended.</p>}
              </>
            )}
          </Panel>
        </div>
        <div className="record-column">
          {plan ? <Plan plan={plan} currency={client.currency} /> : <p>This plan is damaged and cannot be shown.</p>}
          <h2>Earlier versions</h2>
          {earlier.length === 0 && <p>This is the first version.</p>}
          {earlier.map((old) => (
            <section key={old.id}>
              <p>
                Version {old.version}, {old.state}
                {old.decidedBy && ` by ${old.decidedBy} on ${decidedOn(old.decided_at)}`}.
              </p>
              {old.note ? <p className="post">{old.note}</p> : <p className="small">No note.</p>}
            </section>
          ))}
        </div>
      </div>
    </Shell>
  );
}
