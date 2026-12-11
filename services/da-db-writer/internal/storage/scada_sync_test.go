package storage

import (
	"testing"
	"time"
)

func TestBuildBatchCurveScadaSamplesOptionB(t *testing.T) {
	t1 := time.Date(2026, 12, 5, 10, 0, 0, 0, time.UTC)
	t2 := time.Date(2026, 12, 5, 10, 1, 0, 0, time.UTC)

	pts := []CyclicPoint{
		{
			LogTimestamp:      t1,
			TempPV:            95.5,
			TempSP:            98.0,
			TempPT100T2:       0.0,
			PumpSpeedPercent:  85.0,
			ReelSpeedMPM:      240.0,
			VesselPressureBar: 1.8,
			StepNo:            4,
		},
		{
			LogTimestamp:      t2,
			TempPV:            97.2,
			TempSP:            98.0,
			TempPT100T2:       96.4,
			PumpSpeedPercent:  88.0,
			ReelSpeedMPM:      235.0,
			VesselPressureBar: 1.9,
			StepNo:            5,
		},
	}

	// First pass: all points included, Option B excludes TEMPERATURE_PV and STEP_CODE
	samples, maxTS := buildBatchCurveScadaSamples("JF-LB-10", pts, time.Time{})
	if !maxTS.Equal(t2) {
		t.Fatalf("maxTS = %v, want %v", maxTS, t2)
	}
	// t1 has 4 tags (T2=0 skipped), t2 has 5 tags -> total 9
	if len(samples) != 9 {
		t.Fatalf("len(samples) = %d, want 9", len(samples))
	}
	for _, sm := range samples {
		if sm.TagCode == "SMM.JF-LB-10.MAIN_TANK.TEMPERATURE_PV" || sm.TagCode == "SMM.JF-LB-10.PROCESS.STEP_CODE" {
			t.Fatalf("unexpected overlapping tag %q in Option B", sm.TagCode)
		}
		if sm.GatewayID != "da-batch-worker" {
			t.Fatalf("GatewayID = %q, want %q", sm.GatewayID, "da-batch-worker")
		}
	}

	// Re-poll with afterTS = t1: only t2 points (5 tags) should be emitted
	samples2, maxTS2 := buildBatchCurveScadaSamples("JF-LB-10", pts, t1)
	if !maxTS2.Equal(t2) {
		t.Fatalf("maxTS2 = %v, want %v", maxTS2, t2)
	}
	if len(samples2) != 5 {
		t.Fatalf("len(samples2) = %d, want 5", len(samples2))
	}

	// Re-poll with afterTS = t2: nothing new
	samples3, _ := buildBatchCurveScadaSamples("JF-LB-10", pts, t2)
	if len(samples3) != 0 {
		t.Fatalf("len(samples3) = %d, want 0", len(samples3))
	}
}
