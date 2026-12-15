import { randomUUID } from "crypto";
import { getEventStore } from "../runtime/persistence/persistent.event.store";
import { getReplayEngine } from "../runtime/replay-engine/event.replay.engine";
import { getSnapshotEngine } from "../runtime/snapshot-recovery/snapshot.recovery.engine";
import { SelfHealingRuntime } from "../runtime/self-healing/self.healing.runtime";
import { IntegrityCertificationEngine } from "../runtime/integrity-certification/integrity.certification.engine";

const append = (tenant: string, topic: string) => getEventStore(tenant).append({topic,payload:{},actorId:"fixture",actorRole:"system"});

describe("P0 recovery outcome integrity (synthetic process-local fixtures)", () => {
  afterEach(() => jest.restoreAllMocks());
  it.each([0,1])("failed replay with %i previously replayed events cannot report success", async (completed) => {
    const t = randomUUID();
    const snap = getSnapshotEngine(t);
    append(t,"before");
    snap.takeSnapshot();
    if (completed) append(t,"ok");
    append(t,"fail");
    getReplayEngine(t).registerHandler("fail", async () => { throw new Error("fixture replay failure"); });
    const r = await snap.recoverFromLatestSnapshot();
    expect(r.eventsReplayed).toBe(completed);
    expect(r.integrityValid).toBe(true);
    expect(r.success).toBe(false);
    expect(r.summary).toContain("Replay failed");
  });

  it("valid zero-event replay remains a successful simulation", async () => {
    const t = randomUUID();
    const snap = getSnapshotEngine(t);
    append(t,"before");
    snap.takeSnapshot();
    const r = await snap.recoverFromLatestSnapshot();
    expect(r.success).toBe(true);
    expect(r.eventsReplayed).toBe(0);
  });

  it("self-healing propagates a real replay handler failure", async () => {
    const t = randomUUID();
    getSnapshotEngine(t).takeSnapshot();
    append(t,"fail");
    getReplayEngine(t).registerHandler("fail", async () => { throw new Error("fixture replay failure"); });
    const r = await new SelfHealingRuntime(t).triggerHealing("store","fixture","event_store");
    expect(r.outcome).toBe("failure");
    expect(r.completedAt).toBeTruthy();
  });

  it("self-healing refuses a returned integrity failure even if success is true", async () => {
    const t = randomUUID();
    jest.spyOn(getSnapshotEngine(t),"recoverFromLatestSnapshot").mockResolvedValue({
      snapshotId:"fixture",tenantId:t,eventsReplayed:0,recoveredAt:new Date().toISOString(),success:true,integrityValid:false,summary:"fixture"
    });
    const r = await new SelfHealingRuntime(t).triggerHealing("store","fixture","event_store");
    expect(r.outcome).toBe("failure");
  });

  it("self-healing permits successful valid replay simulation", async () => {
    const t = randomUUID();
    getSnapshotEngine(t).takeSnapshot();
    const r = await new SelfHealingRuntime(t).triggerHealing("store","fixture","event_store");
    expect(r.outcome).toBe("success");
  });

  it("successful in-memory recovery must not confer production certification", async () => {
    const t = randomUUID();
    const c = await new IntegrityCertificationEngine(t).runFullCertification();
    expect(c.checks.find(x=>x.category==="recovery")?.status).toBe("warn");
    expect(c.status).not.toBe("certified");
  });

  it("failed recovery must be critical for certification", async () => {
    const t = randomUUID();
    jest.spyOn(getSnapshotEngine(t),"recoverFromLatestSnapshot").mockResolvedValue({
      snapshotId:"fixture",tenantId:t,eventsReplayed:0,recoveredAt:new Date().toISOString(),success:false,integrityValid:true,summary:"fixture"
    });
    const c = await new IntegrityCertificationEngine(t).runFullCertification();
    expect(c.checks.find(x=>x.category==="recovery")?.status).toBe("fail");
    expect(c.status).toBe("failed");
    expect(c.criticalFailures).toContain("Recovery Capability");
  });
});
