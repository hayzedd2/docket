import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import type { Db } from '../src/db/connection.js';
import { createServer } from '../src/server.js';
import { memoryDb } from './helpers.js';

const EXPECTED_TOOLS = [
  'get_profile',
  'update_profile',
  'add_opportunity',
  'next_deadlines',
  'missing_documents',
  'get_status',
  'eligibility_check',
  'log_event',
  'list_opportunities',
  'update_opportunity',
];
const READ_ONLY_TOOLS = [
  'get_profile',
  'next_deadlines',
  'missing_documents',
  'get_status',
  'eligibility_check',
  'list_opportunities',
];
const WRITE_TOOLS = ['update_profile', 'add_opportunity', 'log_event', 'update_opportunity'];

function parse(result: unknown): Record<string, any> {
  const callResult = result as CallToolResult;
  const text = callResult.content.find((block) => block.type === 'text');
  if (!text || text.type !== 'text') throw new Error('expected a text content block');
  return JSON.parse(text.text) as Record<string, any>;
}

describe('MCP protocol integration (in-memory transport)', () => {
  let db: Db;
  let client: Client;
  let server: ReturnType<typeof createServer>;
  let opportunityId: number;

  beforeAll(async () => {
    db = memoryDb();
    let tick = 0;
    const clock = { now: () => new Date(Date.parse('2026-03-10T12:00:00.000Z') + tick++ * 1000) };
    server = createServer(db, clock);
    client = new Client({ name: 'docket-test-client', version: '0.0.0' });
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);
  });

  afterAll(async () => {
    await client.close();
    await server.close();
    db.close();
  });

  it('lists exactly the registered tools with descriptions, schemas and annotations', async () => {
    const { tools } = await client.listTools();
    expect(tools.map((tool) => tool.name)).toEqual(EXPECTED_TOOLS);
    for (const tool of tools) {
      expect(tool.description, tool.name).toBeTruthy();
      expect(tool.inputSchema.type, tool.name).toBe('object');
      expect(tool.annotations?.openWorldHint, tool.name).toBe(false);
      expect(tool.annotations?.destructiveHint, tool.name).toBe(false);
      expect(tool.annotations?.readOnlyHint, tool.name).toBe(READ_ONLY_TOOLS.includes(tool.name));
      expect(tool.annotations?.idempotentHint, tool.name).toBe(READ_ONLY_TOOLS.includes(tool.name));
    }
    expect(tools).toHaveLength(10);
    const listTool = tools.find((tool) => tool.name === 'list_opportunities');
    expect(listTool?.annotations).toMatchObject({ readOnlyHint: true, idempotentHint: true });
    const updateTool = tools.find((tool) => tool.name === 'update_opportunity');
    expect(updateTool?.annotations).toMatchObject({ readOnlyHint: false });
  });

  it('completes a full application-tracking flow through real MCP tool calls', async () => {
    // update_profile -> get_profile
    const updated = parse(
      await client.callTool({
        name: 'update_profile',
        arguments: {
          gpa: 3.6,
          gpa_scale: 4.0,
          graduation_date: '2027-06-30',
          work_experience_months: 18,
          english_test: 'ielts',
          english_score: 7.0,
          english_test_date: '2025-10-01',
        },
      }),
    );
    expect(updated.summary).toContain('Updated profile');
    const profile = parse(await client.callTool({ name: 'get_profile', arguments: {} }));
    expect(profile.profile.gpa).toBe(3.6);
    expect(profile.profile.english_test).toBe('ielts');

    // add_opportunity (official) + an aggregator listing with a past deadline
    const added = parse(
      await client.callTool({
        name: 'add_opportunity',
        arguments: {
          title: 'Global Futures Scholarship',
          organization: 'Meridian Foundation (fictional)',
          type: 'scholarship',
          deadline: '2026-03-24',
          status: 'preparing',
          funding: 'Full tuition + stipend',
          source_url: 'https://example.org/scholarships/global-futures',
          source_kind: 'official',
          fetched_at: '2026-03-01T09:00:00Z',
          min_gpa: 3.5,
          min_work_experience_months: 12,
          english_requirement: 'IELTS 6.5 or TOEFL 90',
          documents: [
            { name: 'CV', status: 'ready' },
            { name: 'Transcript', status: 'needed' },
          ],
          referees: [{ name: 'Dr. Ada Example', status: 'asked', asked_at: '2026-03-01' }],
        },
      }),
    );
    expect(added.summary).toContain('Added opportunity #1');
    expect(added.flags).toEqual([]);
    opportunityId = added.id;

    const aggregator = parse(
      await client.callTool({
        name: 'add_opportunity',
        arguments: {
          title: 'Graduate Data Analyst',
          type: 'job',
          deadline: '2026-03-01',
          source_url: 'https://example.net/listing/42',
          source_kind: 'aggregator',
        },
      }),
    );
    expect(aggregator.flags).toEqual(['aggregator_source']);
    expect(aggregator.summary).toContain('verify details on the official page');
    const aggregatorId = aggregator.id;

    // list_opportunities: every status by default, deadline ascending, nulls last
    const listed = parse(await client.callTool({ name: 'list_opportunities', arguments: {} }));
    expect(listed).toMatchObject({ today: '2026-03-10', count: 2, total: 2, limit: 50 });
    expect(listed.opportunities).toEqual([
      {
        id: aggregatorId,
        title: 'Graduate Data Analyst',
        organization: null,
        type: 'job',
        status: 'saved',
        deadline: '2026-03-01',
        days_left: -9,
        overdue: true,
        source_kind: 'aggregator',
        days_since_last_event: 0,
      },
      {
        id: opportunityId,
        title: 'Global Futures Scholarship',
        organization: 'Meridian Foundation (fictional)',
        type: 'scholarship',
        status: 'preparing',
        deadline: '2026-03-24',
        days_left: 14,
        overdue: false,
        source_kind: 'official',
        days_since_last_event: 0,
      },
    ]);
    const savedOnly = parse(await client.callTool({ name: 'list_opportunities', arguments: { status: 'saved' } }));
    expect(savedOnly.count).toBe(1);
    expect(savedOnly.opportunities[0].id).toBe(aggregatorId);
    const noMatches = parse(await client.callTool({ name: 'list_opportunities', arguments: { status: 'accepted' } }));
    expect(noMatches).toMatchObject({ count: 0, total: 0, opportunities: [] });
    expect(noMatches.summary).toBe('No opportunities match the filters (status accepted).');

    // next_deadlines: the past aggregator job is excluded, the upcoming one has server-computed days_left
    const deadlines = parse(await client.callTool({ name: 'next_deadlines', arguments: { days: 14 } }));
    expect(deadlines.count).toBe(1);
    expect(deadlines.deadlines[0]).toMatchObject({ id: opportunityId, deadline: '2026-03-24', days_left: 14 });

    // missing_documents
    const missing = parse(await client.callTool({ name: 'missing_documents', arguments: { opportunity: opportunityId } }));
    expect(missing.documents).toEqual([{ name: 'Transcript', status: 'needed' }]);
    expect(missing.referees).toEqual([
      { name: 'Dr. Ada Example', status: 'asked', asked_at: '2026-03-01', days_waiting: 9 },
    ]);

    // get_status by title
    const status = parse(await client.callTool({ name: 'get_status', arguments: { opportunity: 'global futures scholarship' } }));
    expect(status.opportunity).toMatchObject({ id: opportunityId, status: 'preparing', deadline: '2026-03-24', days_left: 14, overdue: false });
    expect(status.last_event.type).toBe('created');

    // eligibility_check
    const eligibility = parse(await client.callTool({ name: 'eligibility_check', arguments: { opportunity: opportunityId } }));
    expect(eligibility.overall).toBe('eligible');
    expect(eligibility.checks.map((check: { result: string }) => check.result)).toEqual(['met', 'met', 'met']);

    // log_event: dry_run previews without changing state
    const preview = parse(
      await client.callTool({
        name: 'log_event',
        arguments: { opportunity: opportunityId, type: 'submission', dry_run: true },
      }),
    );
    expect(preview.dry_run).toBe(true);
    expect(preview.status).toBe('submitted');
    expect(parse(await client.callTool({ name: 'get_status', arguments: { opportunity: opportunityId } })).opportunity.status).toBe('preparing');

    // log_event: real document update and submission
    const docUpdate = parse(
      await client.callTool({
        name: 'log_event',
        arguments: { opportunity: opportunityId, type: 'document_update', document: { name: 'transcript', status: 'ready' } },
      }),
    );
    expect(docUpdate.summary).toBe('Updated document "Transcript" on #1 "Global Futures Scholarship": needed -> ready.');
    const submission = parse(
      await client.callTool({
        name: 'log_event',
        arguments: {
          opportunity: opportunityId,
          type: 'submission',
          submission: { cv_version: 'cv-2', sop_version: 'sop-1', submitted_at: '2026-03-09' },
        },
      }),
    );
    expect(submission.summary).toContain('status preparing -> submitted');

    // get_status reflects all of it
    const finalStatus = parse(await client.callTool({ name: 'get_status', arguments: { opportunity: opportunityId } }));
    expect(finalStatus.opportunity.status).toBe('submitted');
    expect(finalStatus.documents).toEqual({
      ready: 2,
      total: 2,
      items: [
        { name: 'CV', status: 'ready' },
        { name: 'Transcript', status: 'ready' },
      ],
    });
    expect(finalStatus.last_event.type).toBe('submission');
    expect(finalStatus.last_submission).toEqual({ cv_version: 'cv-2', sop_version: 'sop-1', submitted_at: '2026-03-09' });

    // after submission the deadline is no longer actionable
    const afterSubmission = parse(await client.callTool({ name: 'next_deadlines', arguments: { days: 14 } }));
    expect(afterSubmission.count).toBe(0);

    // list_opportunities still shows the submitted application, filterable by status
    const submittedList = parse(
      await client.callTool({ name: 'list_opportunities', arguments: { status: ['submitted'] } }),
    );
    expect(submittedList.count).toBe(1);
    expect(submittedList.opportunities[0]).toMatchObject({
      id: opportunityId,
      status: 'submitted',
      days_left: 14,
      overdue: false,
    });

    // update_opportunity: dry_run previews a deadline correction, real run logs a note and keeps status
    const correctedPreview = parse(
      await client.callTool({
        name: 'update_opportunity',
        arguments: { opportunity: 'Global Futures', deadline: '2026-03-27', dry_run: true },
      }),
    );
    expect(correctedPreview).toMatchObject({
      dry_run: true,
      changed: [{ field: 'deadline', from: '2026-03-24', to: '2026-03-27' }],
      event: null,
      flags: [],
    });
    expect(correctedPreview.summary).toContain('Dry run: would update #1');
    expect(correctedPreview.summary).toContain('Reminder: re-confirm the changed deadline/requirements');
    expect(correctedPreview.opportunity).toMatchObject({ deadline: '2026-03-27', status: 'submitted' });
    expect(
      parse(await client.callTool({ name: 'get_status', arguments: { opportunity: opportunityId } })).opportunity.deadline,
    ).toBe('2026-03-24');

    const corrected = parse(
      await client.callTool({
        name: 'update_opportunity',
        arguments: { opportunity: 'Global Futures', deadline: '2026-03-27' },
      }),
    );
    expect(corrected.summary).toContain('Updated #1 "Global Futures Scholarship": deadline 2026-03-24 -> 2026-03-27.');
    expect(corrected.event).toEqual({
      type: 'note',
      note: '[deadline: 2026-03-24 -> 2026-03-27]',
      created_at: expect.any(String),
    });
    const afterCorrection = parse(await client.callTool({ name: 'list_opportunities', arguments: {} }));
    expect(afterCorrection.opportunities.find((row: any) => row.id === opportunityId)).toMatchObject({
      deadline: '2026-03-27',
      days_left: 17,
      status: 'submitted',
      days_since_last_event: 0,
    });

    const invalidStatusChange = (await client.callTool({
      name: 'update_opportunity',
      arguments: { opportunity: opportunityId, status: 'accepted' },
    })) as CallToolResult;
    expect(invalidStatusChange.isError).toBe(true);
    expect(parse(invalidStatusChange).error.code).toBe('invalid_input');
  });

  it('returns structured errors for missing opportunities', async () => {
    const result = (await client.callTool({
      name: 'missing_documents',
      arguments: { opportunity: 'No Such Opportunity' },
    })) as CallToolResult;
    expect(result.isError).toBe(true);
    const body = parse(result);
    expect(body.error.code).toBe('not_found');
    expect(body.summary).toContain('No opportunity matches');
  });

  it('returns the same compact JSON error envelope for invalid arguments at the protocol boundary', async () => {
    const badDays = (await client.callTool({ name: 'next_deadlines', arguments: { days: -3 } })) as CallToolResult;
    expect(badDays.isError).toBe(true);
    const badDaysBody = parse(badDays);
    expect(badDaysBody.error.code).toBe('invalid_input');
    expect(badDaysBody.error.issues).toEqual([{ path: 'days', message: 'days cannot be negative' }]);
    expect(badDaysBody.summary).toBe('Invalid input: days: days cannot be negative');
    expect(badDays.content[0]).toMatchObject({ type: 'text' });

    const badKey = (await client.callTool({ name: 'get_profile', arguments: { gpa: 4 } })) as CallToolResult;
    expect(badKey.isError).toBe(true);
    const badKeyBody = parse(badKey);
    expect(badKeyBody.error.code).toBe('invalid_input');
    expect(badKeyBody.error.issues[0].path).toBe('');
    expect(badKeyBody.summary).not.toContain('\n');
  });

  it('answers unknown tool names with a structured error instead of crashing', async () => {
    const result = (await client.callTool({ name: 'drop_table', arguments: {} })) as CallToolResult;
    expect(result.isError).toBe(true);
    const body = parse(result);
    expect(body.error.code).toBe('unknown_tool');
    expect(body.error.available).toEqual(EXPECTED_TOOLS);
    expect(body.summary).toContain('Unknown tool "drop_table"');
  });
});
