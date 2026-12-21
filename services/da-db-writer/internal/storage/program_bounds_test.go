package storage

import (
	"encoding/json"
	"testing"
	"time"
)

func TestExtractProgramStepBounds(t *testing.T) {
	raw := json.RawMessage(`[
		{"no": 1, "started_at": "2026-12-10T15:38:51+07:00", "ended_at": "2026-12-10T15:45:00+07:00"},
		{"no": 2, "started_at": "2026-12-10T15:45:00+07:00", "ended_at": "2026-12-10T16:10:15+07:00"},
		{"no": 3, "started_at": "2026-12-10T16:10:15+07:00"}
	]`)

	minTS, maxTS := extractProgramStepBounds(raw)
	if minTS == nil {
		t.Fatalf("expected non-nil minTS")
	}
	if maxTS == nil {
		t.Fatalf("expected non-nil maxTS")
	}

	wantMin, _ := time.Parse(time.RFC3339, "2026-12-10T15:38:51+07:00")
	wantMax, _ := time.Parse(time.RFC3339, "2026-12-10T16:10:15+07:00")
	if !minTS.Equal(wantMin) {
		t.Fatalf("minTS = %v, want %v", minTS, wantMin)
	}
	if !maxTS.Equal(wantMax) {
		t.Fatalf("maxTS = %v, want %v", maxTS, wantMax)
	}
}

func TestResolveBatchStartedAtPrefersStepStart(t *testing.T) {
	stepStart, _ := time.Parse(time.RFC3339, "2026-12-21T08:03:05+07:00")
	got := resolveBatchStartedAt("2026-12-18T17:34:28", &stepStart)
	if got == nil || !got.Equal(stepStart) {
		t.Fatalf("got %v, want %v", got, stepStart)
	}

	fallback := resolveBatchStartedAt("2026-12-18T17:34:28", nil)
	if fallback == nil {
		t.Fatalf("expected fallback timestamp when minStepTS is nil")
	}
	wantFallback, _ := time.Parse(time.RFC3339, "2026-12-18T17:34:28+07:00")
	if !fallback.Equal(wantFallback) {
		t.Fatalf("fallback = %v, want %v", fallback, wantFallback)
	}
}
