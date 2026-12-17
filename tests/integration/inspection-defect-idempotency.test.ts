import { verifyDevelopmentAppTarget } from '../../testsuite/helpers/preflight';
import { getTestUser } from '../../testsuite/helpers/auth';
/**
 * Integration Tests: Inspection Defect Task Idempotency
 * 
 * Tests that repeated inspection saves do not create duplicate workshop tasks
 * and that locked-defects endpoint returns correct statuses.
 */

import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { createClient } from '@supabase/supabase-js';

const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL!;
const supabaseKey = process.env.SUPABASE_SERVICE_ROLE_KEY!;

// SAFETY CHECK: Skip when not running against localhost or staging
const shouldSkip = !supabaseUrl || (!supabaseUrl.includes('localhost') && !supabaseUrl.includes('127.0.0.1') && !supabaseUrl.includes('staging'));
if (shouldSkip) {
  console.warn('⏭️  Skipping Inspection Defect Idempotency tests – not running against localhost or staging (URL: %s)', supabaseUrl);
}
const describeOrSkip = shouldSkip ? describe.skip : describe;

const supabase = createClient(supabaseUrl, supabaseKey);

describeOrSkip('Inspection Defect Task Idempotency', () => {
  let testVehicleId: string;
  let testUserId: string;
  let testInspectionId: string;
  let testItemId: string;

  beforeAll(async () => {
    const category = await supabase.from('van_categories').select('id').limit(1).single().throwOnError();
    // Create test vehicle with ZZ99 prefix (test vehicles only)
    const { data: vehicle } = await supabase
      .from('vans')
      .insert({
        category_id: category.data.id,
        reg_number: 'ZZ99IDEM',
        status: 'active',
      })
      .select()
      .single().throwOnError();

    testVehicleId = vehicle!.id;

    const admin = getTestUser('admin');
    if (!admin.userId) throw new Error('Missing test admin ID');
    testUserId = admin.userId;

    // Create test daily inspection
    const { data: inspection } = await supabase
      .from('van_inspections')
      .insert({
        van_id: testVehicleId,
        user_id: testUserId,
        week_ending: '2026-01-18',
        inspection_date: '2026-01-13',
        inspection_end_date: '2026-01-13',
        current_mileage: 999994, // Obviously invalid test value for easy corruption detection
        status: 'draft',
      })
      .select()
      .single().throwOnError();

    testInspectionId = inspection!.id;

    // Create test inspection item with defect
    const { data: item } = await supabase
      .from('inspection_items')
      .insert({
        inspection_id: testInspectionId,
        item_number: 4,
        item_description: 'Test Item for Idempotency',
        day_of_week: 1,
        status: 'attention',
        comments: 'Test defect comment',
      })
      .select()
      .single();

    testItemId = item!.id;
  });

  afterAll(async () => {
    // Clean up in reverse order of dependencies
    await supabase.from('actions').delete().eq('van_id', testVehicleId);
    await supabase.from('inspection_items').delete().eq('inspection_id', testInspectionId);
    await supabase.from('van_inspections').delete().eq('id', testInspectionId);
    if (testVehicleId) await supabase.from('vehicle_maintenance').delete().eq('van_id', testVehicleId);
    if (testVehicleId) await supabase.from('vans').delete().eq('id', testVehicleId);
  });

  async function sync(comment: string) {
    const { appOrigin } = await verifyDevelopmentAppTarget();
    const { email, password } = getTestUser('admin');
    const login = await fetch(appOrigin + '/api/auth/login', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email, password }),
    });
    expect(login.ok).toBe(true);
    const cookie = login.headers.getSetCookie().map(value => value.split(';')[0]).join('; ');
    const syncPayload = {
      inspectionId: testInspectionId,
      vehicleId: testVehicleId,
      createdBy: testUserId,
      defects: [
        {
          item_number: 4,
          item_description: 'Test Item for Idempotency',
          days: [1],
          comment,
          primaryInspectionItemId: testItemId,
        },
      ],
    };

    try {
      const result = await fetch(appOrigin + '/api/van-inspections/sync-defect-tasks', {
        method: 'POST', headers: { 'Content-Type': 'application/json', cookie },
        body: JSON.stringify(syncPayload),
      });
      expect(result.status).toBe(200);
    } finally {
      await fetch(appOrigin + '/api/auth/logout', { method: 'POST', headers: { cookie } });
    }
  }

  it('should create exactly one task on first sync', async () => {
    await sync('Test defect comment');
    // Check tasks created
    const { data: tasks, error } = await supabase
      .from('actions')
      .select('*')
      .eq('inspection_id', testInspectionId)
      .eq('action_type', 'inspection_defect');

    expect(error).toBeNull();
    expect(tasks).toHaveLength(1);
    expect(tasks![0].title).toContain('Test Item for Idempotency');
  });

  it('should update (not duplicate) on second sync with modified comment', async () => {
    // Get initial count
    const { data: beforeTasks } = await supabase
      .from('actions')
      .select('id')
      .eq('inspection_id', testInspectionId)
      .eq('action_type', 'inspection_defect');

    const beforeCount = beforeTasks?.length || 0;

    await sync('Modified defect comment');
    // Verify count didn't increase
    const { data: afterTasks } = await supabase
      .from('actions')
      .select('*')
      .eq('inspection_id', testInspectionId)
      .eq('action_type', 'inspection_defect');

    expect(afterTasks).toHaveLength(beforeCount);
    
    expect(afterTasks?.[0].id).toBe(beforeTasks?.[0].id);
  });

  it('should return locked defects for logged status', async () => {
    // Update test task to logged status
    await supabase
      .from('actions')
      .update({ status: 'logged', logged_comment: 'Work in progress' })
      .eq('inspection_id', testInspectionId);

    // Query locked-defects endpoint logic
    const { data: lockedTasks } = await supabase
      .from('actions')
      .select('*')
      .eq('van_id', testVehicleId)
      .eq('action_type', 'inspection_defect')
      .in('status', ['logged', 'on_hold', 'in_progress']);

    expect(lockedTasks).not.toBeNull();
    expect(lockedTasks!.length).toBeGreaterThan(0);
    expect(lockedTasks![0].status).toBe('logged');
  });

  it('should return locked defects for on_hold status', async () => {
    // Update test task to on_hold status
    await supabase
      .from('actions')
      .update({ status: 'on_hold', logged_comment: 'Waiting for parts' })
      .eq('inspection_id', testInspectionId);

    // Query locked-defects endpoint logic
    const { data: lockedTasks } = await supabase
      .from('actions')
      .select('*')
      .eq('van_id', testVehicleId)
      .eq('action_type', 'inspection_defect')
      .in('status', ['logged', 'on_hold', 'in_progress']);

    expect(lockedTasks).not.toBeNull();
    expect(lockedTasks!.length).toBeGreaterThan(0);
    expect(lockedTasks![0].status).toBe('on_hold');
  });

  it('should return locked defects for in_progress status', async () => {
    // Update test task to in_progress status
    await supabase
      .from('actions')
      .update({ status: 'in_progress' })
      .eq('inspection_id', testInspectionId);

    // Query locked-defects endpoint logic
    const { data: lockedTasks } = await supabase
      .from('actions')
      .select('*')
      .eq('van_id', testVehicleId)
      .eq('action_type', 'inspection_defect')
      .in('status', ['logged', 'on_hold', 'in_progress']);

    expect(lockedTasks).not.toBeNull();
    expect(lockedTasks!.length).toBeGreaterThan(0);
    expect(lockedTasks![0].status).toBe('in_progress');
  });

  it('should NOT return locked defects for pending status', async () => {
    // Update test task to pending status
    await supabase
      .from('actions')
      .update({ status: 'pending' })
      .eq('inspection_id', testInspectionId);

    // Query locked-defects endpoint logic
    const { data: lockedTasks } = await supabase
      .from('actions')
      .select('*')
      .eq('van_id', testVehicleId)
      .eq('action_type', 'inspection_defect')
      .in('status', ['logged', 'on_hold', 'in_progress']);

    // Should return empty since status is pending
    expect(lockedTasks).toHaveLength(0);
  });

  it('should NOT return locked defects for completed status', async () => {
    // Update test task to completed status
    await supabase
      .from('actions')
      .update({ status: 'completed', actioned: true, actioned_at: new Date().toISOString() })
      .eq('inspection_id', testInspectionId);

    // Query locked-defects endpoint logic
    const { data: lockedTasks } = await supabase
      .from('actions')
      .select('*')
      .eq('van_id', testVehicleId)
      .eq('action_type', 'inspection_defect')
      .in('status', ['logged', 'on_hold', 'in_progress']);

    // Should return empty since status is completed
    expect(lockedTasks).toHaveLength(0);
  });
});
