package storage

import (
	"context"
	"testing"
)

func TestResolveTelemetryBatchCache(t *testing.T) {
	ctx := context.Background()
	st := &Storage{}

	// 1. Seed cache from STATUS.ACT (batch_no != batch_ref)
	st.setActiveBatch("10B", "JF-LB-10", "PKV401", "072162")

	// Empty telemetry payload from da-setex-collector should resolve both from cache
	bno, bref := st.resolveTelemetryBatch(ctx, "10B", "JF-LB-10", "", "")
	if bno != "PKV401" || bref != "072162" {
		t.Fatalf("resolveTelemetryBatch() = (%q, %q), want (%q, %q)", bno, bref, "PKV401", "072162")
	}

	// Lookup by asset_id alone when machine_id is absent
	bno, bref = st.resolveTelemetryBatch(ctx, "", "JF-LB-10", "", "")
	if bno != "PKV401" || bref != "072162" {
		t.Fatalf("resolveTelemetryBatch(asset only) = (%q, %q), want (%q, %q)", bno, bref, "PKV401", "072162")
	}

	// Placeholder values ("000000", "UNKNOWN") should be ignored and fall back to cache
	bno, bref = st.resolveTelemetryBatch(ctx, "10B", "JF-LB-10", "000000", "UNKNOWN")
	if bno != "PKV401" || bref != "072162" {
		t.Fatalf("resolveTelemetryBatch(placeholders) = (%q, %q), want (%q, %q)", bno, bref, "PKV401", "072162")
	}

	// Clearing on IDLE should stop tagging subsequent telemetry with the old batch
	st.clearActiveBatch("10B", "JF-LB-10")
	bno, bref = st.resolveTelemetryBatch(ctx, "10B", "JF-LB-10", "", "")
	if bno != "" || bref != "" {
		t.Fatalf("resolveTelemetryBatch(after clear) = (%q, %q), want (\"\", \"\")", bno, bref)
	}
}
