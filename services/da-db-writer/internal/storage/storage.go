package storage

import (
	"context"
	"encoding/json"
	"fmt"
	"log/slog"
	"math"
	"sort"
	"strconv"
	"strings"
	"sync"
	"time"

	"da-db-writer/internal/kafka"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
)

type activeBatchInfo struct {
	BatchNo  string
	BatchRef string
}

type scadaTelemetrySample struct {
	AssetID   string
	TagCode   string
	SourceTS  time.Time
	Value     float64
	GatewayID string
}

type Storage struct {
	jetflowPool     *pgxpool.Pool
	scadaPool       *pgxpool.Pool
	logger          *slog.Logger
	knownAssets     sync.Map // map[string]bool (asset_id -> exists in pt_smm_scada.asset)
	knownTagDefs    sync.Map // map[string]struct{} (tag_code already registered in tag_definition)
	activeBatches   sync.Map // map[string]activeBatchInfo (machine_id/asset_id -> active batch_no + batch_ref)
	batchLookupDone sync.Map // map[string]struct{} (machine_id already seeded from DB on startup)
	lastCurveTS     sync.Map // map[string]time.Time (asset_id|batch_ref -> latest curve timestamp synced to telemetry_sample)
	kafkaProducer   *kafka.Producer
}

func (s *Storage) SetKafkaProducer(p *kafka.Producer) {
	s.kafkaProducer = p
}

type TagMetric struct {
	Value   float64     `json:"value"`
	Raw     interface{} `json:"raw"`
	Unit    string      `json:"unit"`
	Role    string      `json:"role"`
	Quality int         `json:"quality"`
}

type TelemetryPayload struct {
	Timestamp time.Time            `json:"timestamp"`
	GatewayID string               `json:"gateway_id,omitempty"`
	AssetID   string               `json:"asset_id"`
	MachineID string               `json:"machine_id"`
	BatchNo   string               `json:"batch_no,omitempty"`
	BatchRef  string               `json:"batch_ref,omitempty"`
	StepNo    int                  `json:"step_no,omitempty"`
	ProgramNo string               `json:"program_no,omitempty"`
	Tags      map[string]TagMetric `json:"tags"`
}

type ActInterventionEvent struct {
	Type          string  `json:"type"`
	DetectedAt    string  `json:"detected_at"`
	StepNo        int     `json:"step_no"`
	Slot          int     `json:"slot"`
	FuncID        int     `json:"func_id,omitempty"`
	Func          string  `json:"func,omitempty"`
	ParamIndex    int     `json:"param_index"`
	ParameterName string  `json:"parameter_name,omitempty"`
	Unit          string  `json:"unit,omitempty"`
	Before        float64 `json:"before"`
	After         float64 `json:"after"`
	Delta         float64 `json:"delta"`
	AlarmCode     int     `json:"alarm_code"`
	FromStep      int     `json:"from_step,omitempty"`
	ToStep        int     `json:"to_step,omitempty"`
}

type StatusPayload struct {
	Timestamp          time.Time              `json:"timestamp"`
	GatewayID          string                 `json:"gateway_id,omitempty"`
	AssetID            string                 `json:"asset_id"`
	MachineID          string                 `json:"machine_id"`
	ConnectionStatus   string                 `json:"connection_status"`
	MachineState       string                 `json:"machine_state,omitempty"`
	BatchNo            string                 `json:"batch_no"`
	BatchRef           string                 `json:"batch_ref,omitempty"`
	StepNo             int                    `json:"step_no"`
	ProgramNo          string                 `json:"program_no"`
	ProgramCode        string                 `json:"program_code,omitempty"`
	ProgramName        string                 `json:"program_name,omitempty"`
	IsRunning          int                    `json:"is_running"`
	IsPaused           int                    `json:"is_paused"`
	IsProgramEnd       int                    `json:"is_program_end"`
	RunModeCode           int                    `json:"run_mode_code"`
	BlockState            int                    `json:"block_state"`
	FunctionCode          int                    `json:"function_code"`
	FTPStatus             string                 `json:"ftp_status,omitempty"`
	BatchCompletionStatus string                 `json:"batch_completion_status,omitempty"`
	ErrorDetail           string                 `json:"error_detail,omitempty"`
	InterventionEvents    []ActInterventionEvent `json:"intervention_events,omitempty"`
}

type CyclicPoint struct {
	LogTimestamp      time.Time `json:"log_timestamp"`
	MachineNo         string    `json:"machine_no"`
	BatchRefNo        string    `json:"batch_ref_no"`
	TempPV            float64   `json:"temp_pv"`
	TempSP            float64   `json:"temp_sp"`
	TempPT100T2       float64   `json:"temp_pt100_t2"`
	PumpSpeedPercent  float64   `json:"pump_speed_percent"`
	ReelSpeedMPM      float64   `json:"reel_speed_mpm"`
	VesselPressureBar float64   `json:"vessel_pressure_bar"`
	StepNo            int       `json:"step_no"`
	RawDigitalBits    int       `json:"raw_digital_bits"`
}

type BatchCurvePayload struct {
	GatewayID string        `json:"gateway_id,omitempty"`
	AssetID   string        `json:"asset_id"`
	MachineID string        `json:"machine_id"`
	BatchNo   string        `json:"batch_no"`
	BatchRef  string        `json:"batch_ref,omitempty"`
	Points    []CyclicPoint `json:"points"`
}

type BatchInfoMeta struct {
	ProgramCode       string   `json:"program_code,omitempty"`
	CustomerName      string   `json:"customer_name,omitempty"`
	FabricType        string   `json:"fabric_type,omitempty"`
	OrderNo           string   `json:"order_no,omitempty"`
	ColorName         string   `json:"color_name,omitempty"`
	ProgramName       string   `json:"program_name,omitempty"`
	StartedAt         string   `json:"started_at,omitempty"`
	WeightKg          *float64 `json:"weight_kg,omitempty"`
	LengthM           *float64 `json:"length_m,omitempty"`
	LiquorRatio       *float64 `json:"liquor_ratio,omitempty"`
	WaterVolumeL      *float64 `json:"water_volume_l,omitempty"`
	SpeedSetMpm       *float64 `json:"speed_set_mpm,omitempty"`
	CycleTimeMin      *float64 `json:"cycle_time_min,omitempty"`
	Nozzle            *float64 `json:"nozzle,omitempty"`
	MainPumpSpeedPct  *float64 `json:"main_pump_speed_pct,omitempty"`
	ResMoisturePct    *float64 `json:"res_moisture_pct,omitempty"`
	SodaAdditionL     *float64 `json:"soda_addition_l,omitempty"`
	SaltAdditionL     *float64 `json:"salt_addition_l,omitempty"`
	DyestuffAdditionL *float64 `json:"dyestuff_addition_l,omitempty"`
	WaterAdditionL    *float64 `json:"water_addition_l,omitempty"`
	FabricWidthCm     *float64 `json:"fabric_width_cm,omitempty"`
}

type BatchSummaryMeta struct {
	TotalWaitSec   int     `json:"total_wait_sec,omitempty"`
	TotalPauses    int     `json:"total_pauses,omitempty"`
	TotalJumps     int     `json:"total_jumps,omitempty"`
	TotalAlarms    int     `json:"total_alarms,omitempty"`
	TotalOverrides int     `json:"total_overrides,omitempty"`
	WaterL         float64 `json:"water_l,omitempty"`
	SteamKg        float64 `json:"steam_kg,omitempty"`
	PowerKwh       float64 `json:"power_kwh,omitempty"`
	BatchEnded     bool    `json:"batch_ended,omitempty"`
}

type OperatorEventItem struct {
	TS            string  `json:"ts"`
	Type          string  `json:"type"`
	StepNo        int     `json:"step_no,omitempty"`
	FromStep      int     `json:"from_step,omitempty"`
	ToStep        int     `json:"to_step,omitempty"`
	FuncID        int     `json:"func_id,omitempty"`
	Code          int     `json:"code,omitempty"`
	WaitSec       int     `json:"wait_sec,omitempty"`
	ParameterName string  `json:"parameter_name,omitempty"`
	Unit          string  `json:"unit,omitempty"`
	ValueBefore   float64 `json:"value_before,omitempty"`
	ValueAfter    float64 `json:"value_after,omitempty"`
	Delta         float64 `json:"delta,omitempty"`
	Detail        string  `json:"detail,omitempty"`
}

type BatchAlarmMeta struct {
	AlarmTimestamp string  `json:"alarm_timestamp"`
	AlarmCode      string  `json:"alarm_code"`
	AlarmText      string  `json:"alarm_text"`
	StepNo         int     `json:"step_no"`
	Severity       string  `json:"severity"`
	ClearedAt      *string `json:"cleared_at,omitempty"`
}

type BatchProgramPayload struct {
	GatewayID         string              `json:"gateway_id,omitempty"`
	AssetID           string              `json:"asset_id"`
	MachineNo         string              `json:"machine_no"`
	BatchNo           string              `json:"batch_no"`
	BatchRef          string              `json:"batch_ref,omitempty"`
	ProgramNo         string              `json:"program_no"`
	ProgramName       string              `json:"program_name"`
	ProgramFile       string              `json:"program_file"`
	ProgramSource     string              `json:"program_source"`
	CurrentStep       int                 `json:"current_step"`
	TotalSteps        int                 `json:"total_steps"`
	BatchInfo         *BatchInfoMeta      `json:"batch_info,omitempty"`
	OperatorTimeline  []OperatorEventItem `json:"operator_timeline,omitempty"`
	SetpointOverrides []OperatorEventItem `json:"setpoint_overrides,omitempty"`
	BatchAlarms       []BatchAlarmMeta    `json:"batch_alarms,omitempty"`
	BatchSummary      *BatchSummaryMeta   `json:"batch_summary,omitempty"`
	HasPRLog          bool                `json:"has_pr_log,omitempty"`
	InterventActive   int                 `json:"intervent_active"`
	Program           json.RawMessage     `json:"program"`
}

type AlarmItem struct {
	BatchRefNo     string     `json:"batch_ref_no"`
	MachineNo      string     `json:"machine_no"`
	AlarmTimestamp time.Time  `json:"alarm_timestamp"`
	AlarmCode      string     `json:"alarm_code"`
	AlarmText      string     `json:"alarm_text"`
	StepNo         int        `json:"step_no"`
	OperatorID     int        `json:"operator_id"`
	Severity       string     `json:"severity"`
	ClearedAt      *time.Time `json:"cleared_at,omitempty"`
}

type AlarmsPayload struct {
	AssetID   string      `json:"asset_id"`
	MachineID string      `json:"machine_id"`
	Alarms    []AlarmItem `json:"alarms"`
}

type MachineConfigPayload struct {
	Timestamp          time.Time       `json:"timestamp"`
	MachineNo          string          `json:"machine_no"`
	AssetID            string          `json:"asset_id"`
	ControllerType     string          `json:"controller_type"`
	CapacityKg         float64         `json:"capacity_kg"`
	MinLoadKg          float64         `json:"min_load_kg"`
	MinFillL           float64         `json:"min_fill_l"`
	MaxFillL           float64         `json:"max_fill_l"`
	MinLiquorRatio     float64         `json:"min_liquor_ratio"`
	MaxLiquorRatio     float64         `json:"max_liquor_ratio"`
	MaxTempC           float64         `json:"max_temp_c"`
	MaxDiffPressureBar float64         `json:"max_diff_pressure_bar"`
	HasStockTank       bool            `json:"has_stock_tank"`
	TanksJSON          json.RawMessage `json:"tanks_json"`
	ConfigHash         string          `json:"config_hash"`
}

type HmiEventItem struct {
	Timestamp   string `json:"timestamp"`
	SeqNo       int    `json:"seq_no"`
	BatchNo     string `json:"batch_no"`
	PlcID       string `json:"plc_id"`
	Category    string `json:"category"`
	Code        int    `json:"code"`
	State       string `json:"state"`
	Description string `json:"description"`
}

type HmiEventsPayload struct {
	AssetID   string         `json:"asset_id"`
	MachineID string         `json:"machine_id"`
	BatchNo   string         `json:"batch_no"`
	Events    []HmiEventItem `json:"events"`
}

func NewStorage(ctx context.Context, jetflowURL, scadaURL string, maxConns, minConns int32, logger *slog.Logger) (*Storage, error) {
	jfCfg, err := pgxpool.ParseConfig(jetflowURL)
	if err != nil {
		return nil, fmt.Errorf("parse jetflow url: %w", err)
	}
	if maxConns > 0 {
		jfCfg.MaxConns = maxConns
	}
	if minConns > 0 {
		jfCfg.MinConns = minConns
	}

	jfPool, err := pgxpool.NewWithConfig(ctx, jfCfg)
	if err != nil {
		return nil, fmt.Errorf("connect jetflow pool: %w", err)
	}

	scadaCfg, err := pgxpool.ParseConfig(scadaURL)
	if err != nil {
		jfPool.Close()
		return nil, fmt.Errorf("parse scada url: %w", err)
	}
	if maxConns > 0 {
		scadaCfg.MaxConns = maxConns
	}
	if minConns > 0 {
		scadaCfg.MinConns = minConns
	}

	scadaPool, err := pgxpool.NewWithConfig(ctx, scadaCfg)
	if err != nil {
		jfPool.Close()
		return nil, fmt.Errorf("connect scada pool: %w", err)
	}

	st := &Storage{
		jetflowPool: jfPool,
		scadaPool:   scadaPool,
		logger:      logger,
	}
	st.ensureDatalogBatchColumns(ctx)
	st.ensureScadaTelemetryIndex(ctx)
	return st, nil
}

// ensureScadaTelemetryIndex ensures pt_smm_scada.telemetry_sample has a unique index on (asset_id, tag_code, source_ts)
// so re-polled batch_curve samples can be inserted idempotently with ON CONFLICT DO NOTHING.
func (s *Storage) ensureScadaTelemetryIndex(ctx context.Context) {
	if s.scadaPool == nil {
		return
	}
	if _, err := s.scadaPool.Exec(ctx, `
		CREATE UNIQUE INDEX IF NOT EXISTS uq_telemetry_sample_asset_tag_ts
		ON telemetry_sample (asset_id, tag_code, source_ts);
	`); err != nil && s.logger != nil {
		s.logger.Warn("Failed ensuring telemetry_sample unique index", "error", err)
	}
}

type scadaTagDefInput struct {
	TagCode           string
	AssetID           string
	SignalRole        string
	EngineeringUnit   string
	StaleAfterSeconds int
	DisplayName       string
}

type scadaTagLatestInput struct {
	TagCode  string
	AssetID  string
	Value    float64
	SourceTS time.Time
}

func (s *Storage) copyUpsertTagDefinitions(ctx context.Context, defs []scadaTagDefInput) error {
	if s.scadaPool == nil || len(defs) == 0 {
		return nil
	}
	dedup := make(map[string]scadaTagDefInput, len(defs))
	for _, d := range defs {
		if d.TagCode == "" || d.AssetID == "" {
			continue
		}
		if d.SignalRole == "" {
			d.SignalRole = "PV"
		}
		if d.StaleAfterSeconds <= 0 {
			d.StaleAfterSeconds = 60
		}
		if d.DisplayName == "" {
			d.DisplayName = d.TagCode
		}
		dedup[d.TagCode] = d
	}
	if len(dedup) == 0 {
		return nil
	}
	copyRows := make([][]interface{}, 0, len(dedup))
	for _, d := range dedup {
		copyRows = append(copyRows, []interface{}{
			d.TagCode, d.AssetID, d.SignalRole, d.EngineeringUnit, d.StaleAfterSeconds, d.DisplayName,
		})
	}

	tx, err := s.scadaPool.Begin(ctx)
	if err != nil {
		return err
	}
	defer func() { _ = tx.Rollback(ctx) }()

	if _, err := tx.Exec(ctx, `
		CREATE TEMP TABLE tmp_tag_definition ON COMMIT DROP AS
		SELECT tag_code, asset_id, signal_role, engineering_unit, stale_after_seconds, display_name
		FROM tag_definition LIMIT 0;
	`); err != nil {
		return err
	}

	if _, err := tx.CopyFrom(
		ctx,
		pgx.Identifier{"tmp_tag_definition"},
		[]string{"tag_code", "asset_id", "signal_role", "engineering_unit", "stale_after_seconds", "display_name"},
		pgx.CopyFromRows(copyRows),
	); err != nil {
		return err
	}

	if _, err := tx.Exec(ctx, `
		INSERT INTO tag_definition (tag_code, asset_id, signal_role, engineering_unit, source_status, active, created_at, stale_after_seconds, freshness_mode, display_name)
		SELECT tag_code, asset_id, signal_role, engineering_unit, 'LIVE', TRUE, NOW(), stale_after_seconds, 'TAG_TIMESTAMP', display_name
		FROM tmp_tag_definition
		ON CONFLICT (tag_code) DO UPDATE SET
			asset_id = EXCLUDED.asset_id,
			signal_role = EXCLUDED.signal_role;
	`); err != nil {
		return err
	}

	return tx.Commit(ctx)
}

func (s *Storage) copyUpsertTagLatest(ctx context.Context, rows []scadaTagLatestInput) error {
	if s.scadaPool == nil || len(rows) == 0 {
		return nil
	}
	dedup := make(map[string]scadaTagLatestInput, len(rows))
	for _, r := range rows {
		if r.TagCode == "" || r.AssetID == "" {
			continue
		}
		if prev, ok := dedup[r.TagCode]; !ok || !r.SourceTS.Before(prev.SourceTS) {
			dedup[r.TagCode] = r
		}
	}
	if len(dedup) == 0 {
		return nil
	}
	copyRows := make([][]interface{}, 0, len(dedup))
	for _, r := range dedup {
		copyRows = append(copyRows, []interface{}{r.TagCode, r.AssetID, r.Value, r.SourceTS})
	}

	tx, err := s.scadaPool.Begin(ctx)
	if err != nil {
		return err
	}
	defer func() { _ = tx.Rollback(ctx) }()

	if _, err := tx.Exec(ctx, `
		CREATE TEMP TABLE tmp_tag_latest ON COMMIT DROP AS
		SELECT tag_code, asset_id, value_number, source_ts
		FROM tag_latest LIMIT 0;
	`); err != nil {
		return err
	}

	if _, err := tx.CopyFrom(
		ctx,
		pgx.Identifier{"tmp_tag_latest"},
		[]string{"tag_code", "asset_id", "value_number", "source_ts"},
		pgx.CopyFromRows(copyRows),
	); err != nil {
		return err
	}

	if _, err := tx.Exec(ctx, `
		INSERT INTO tag_latest (tag_code, asset_id, value_number, quality, source_ts, ingested_at, updated_at, message_id)
		SELECT tag_code, asset_id, value_number, 'GOOD', source_ts, NOW(), NOW(), gen_random_uuid()
		FROM tmp_tag_latest
		ON CONFLICT (tag_code) DO UPDATE SET
			asset_id = EXCLUDED.asset_id,
			value_number = EXCLUDED.value_number,
			quality = 'GOOD',
			source_ts = EXCLUDED.source_ts,
			ingested_at = NOW(),
			updated_at = NOW(),
			message_id = gen_random_uuid()
		WHERE EXCLUDED.source_ts >= tag_latest.source_ts;
	`); err != nil {
		return err
	}

	return tx.Commit(ctx)
}

func resolveGatewayID(raw, fallback string) string {
	if g := strings.TrimSpace(raw); g != "" {
		return g
	}
	return fallback
}

func (s *Storage) insertScadaTelemetrySamples(ctx context.Context, samples []scadaTelemetrySample) {
	if s.scadaPool == nil || len(samples) == 0 {
		return
	}
	copyRows := make([][]interface{}, 0, len(samples))
	for _, sm := range samples {
		var gw interface{}
		if g := strings.TrimSpace(sm.GatewayID); g != "" {
			gw = g
		}
		copyRows = append(copyRows, []interface{}{sm.AssetID, sm.TagCode, sm.SourceTS, sm.Value, gw})
	}

	tx, err := s.scadaPool.Begin(ctx)
	if err != nil {
		if s.logger != nil {
			s.logger.Warn("Error starting tx for pt_smm_scada.telemetry_sample", "error", err)
		}
		return
	}
	defer func() { _ = tx.Rollback(ctx) }()

	if _, err := tx.Exec(ctx, `
		CREATE TEMP TABLE tmp_telemetry_sample ON COMMIT DROP AS
		SELECT asset_id, tag_code, source_ts, value_number, gateway_id
		FROM telemetry_sample LIMIT 0;
	`); err != nil {
		if s.logger != nil {
			s.logger.Warn("Error creating temp table for telemetry_sample", "error", err)
		}
		return
	}

	if _, err := tx.CopyFrom(
		ctx,
		pgx.Identifier{"tmp_telemetry_sample"},
		[]string{"asset_id", "tag_code", "source_ts", "value_number", "gateway_id"},
		pgx.CopyFromRows(copyRows),
	); err != nil {
		if s.logger != nil {
			s.logger.Warn("Error bulk copying tmp_telemetry_sample", "rows", len(copyRows), "error", err)
		}
		return
	}

	// Direct bulk insert without dedup/ON CONFLICT for maximum throughput until
	// uq_telemetry_sample_asset_tag_ts is created on the hypertable.
	if _, err := tx.Exec(ctx, `
		INSERT INTO telemetry_sample (asset_id, tag_code, source_ts, value_number, gateway_id, quality, message_id)
		SELECT asset_id, tag_code, source_ts, value_number, gateway_id, 'GOOD', gen_random_uuid()
		FROM tmp_telemetry_sample;
	`); err != nil {
		if s.logger != nil {
			s.logger.Warn("Error merging pt_smm_scada.telemetry_sample", "rows", len(copyRows), "error", err)
		}
		return
	}

	if err := tx.Commit(ctx); err != nil && s.logger != nil {
		s.logger.Warn("Error committing pt_smm_scada.telemetry_sample", "rows", len(copyRows), "error", err)
	}
}

// ensureScadaTagDefinitions registers tag codes in pt_smm_scada.tag_definition if not yet cached.
func (s *Storage) ensureScadaTagDefinitions(ctx context.Context, assetID string, defs []struct {
	code string
	role string
	unit string
}) {
	if s.scadaPool == nil || assetID == "" || len(defs) == 0 {
		return
	}
	toAdd := make([]scadaTagDefInput, 0, len(defs))
	added := make([]string, 0, len(defs))
	for _, d := range defs {
		if _, seen := s.knownTagDefs.Load(d.code); seen {
			continue
		}
		role := d.role
		if role == "" {
			role = "PV"
		}
		toAdd = append(toAdd, scadaTagDefInput{
			TagCode:           d.code,
			AssetID:           assetID,
			SignalRole:        role,
			EngineeringUnit:   d.unit,
			StaleAfterSeconds: 60,
			DisplayName:       d.code,
		})
		added = append(added, d.code)
	}
	if len(toAdd) == 0 {
		return
	}
	if err := s.copyUpsertTagDefinitions(ctx, toAdd); err == nil {
		for _, code := range added {
			s.knownTagDefs.Store(code, struct{}{})
		}
	}
}

// buildBatchCurveScadaSamples converts PR<batch>.LOG points into pt_smm_scada.telemetry_sample rows
// using Option B: only metrics not already sent by da-setex-collector (skipping TEMPERATURE_PV and STEP_CODE).
func buildBatchCurveScadaSamples(assetID string, points []CyclicPoint, afterTS time.Time) ([]scadaTelemetrySample, time.Time) {
	aid := strings.TrimSpace(assetID)
	if aid == "" || len(points) == 0 {
		return nil, afterTS
	}
	maxTS := afterTS
	samples := make([]scadaTelemetrySample, 0, len(points)*5)
	for _, pt := range points {
		if pt.LogTimestamp.IsZero() {
			continue
		}
		if !afterTS.IsZero() && !pt.LogTimestamp.After(afterTS) {
			continue
		}
		if pt.LogTimestamp.After(maxTS) {
			maxTS = pt.LogTimestamp
		}
		samples = append(samples,
			scadaTelemetrySample{aid, fmt.Sprintf("SMM.%s.MAIN_TANK.TEMPERATURE_SV", aid), pt.LogTimestamp, pt.TempSP, "da-batch-worker"},
			scadaTelemetrySample{aid, fmt.Sprintf("SMM.%s.CIRCULATION_PUMP.SPEED_PV", aid), pt.LogTimestamp, pt.PumpSpeedPercent, "da-batch-worker"},
			scadaTelemetrySample{aid, fmt.Sprintf("SMM.%s.REEL.SPEED_PV", aid), pt.LogTimestamp, pt.ReelSpeedMPM, "da-batch-worker"},
			scadaTelemetrySample{aid, fmt.Sprintf("SMM.%s.VESSEL.PRESSURE_PV", aid), pt.LogTimestamp, pt.VesselPressureBar, "da-batch-worker"},
		)
		if pt.TempPT100T2 > 0 {
			samples = append(samples, scadaTelemetrySample{
				aid, fmt.Sprintf("SMM.%s.MAIN_TANK.TEMPERATURE_T2_PV", aid), pt.LogTimestamp, pt.TempPT100T2, "da-batch-worker",
			})
		}
	}
	return samples, maxTS
}

// ensureDatalogBatchColumns adds batch_no to datalog_cyclic_records and batch_ref_no to datalog_iw_records if missing.
func (s *Storage) ensureDatalogBatchColumns(ctx context.Context) {
	if s.jetflowPool == nil {
		return
	}
	stmts := []string{
		`ALTER TABLE datalog_cyclic_records ADD COLUMN IF NOT EXISTS batch_no VARCHAR(50);`,
		`CREATE INDEX IF NOT EXISTS idx_cyclic_batch_no_time ON datalog_cyclic_records (batch_no, log_timestamp);`,
		`ALTER TABLE datalog_iw_records ADD COLUMN IF NOT EXISTS batch_ref_no VARCHAR(50);`,
		`CREATE INDEX IF NOT EXISTS idx_iw_batch_ref_time ON datalog_iw_records (batch_ref_no, time);`,
	}
	for _, q := range stmts {
		if _, err := s.jetflowPool.Exec(ctx, q); err != nil && s.logger != nil {
			s.logger.Warn("Failed ensuring datalog batch column/index", "query", q, "error", err)
		}
	}
}

func cleanBatchIdentifier(val string) string {
	v := strings.TrimSpace(val)
	if v == "" || v == "000000" || strings.EqualFold(v, "UNKNOWN") {
		return ""
	}
	return v
}

func (s *Storage) setActiveBatch(machineID, assetID, batchNo, batchRef string) {
	bno := cleanBatchIdentifier(batchNo)
	bref := cleanBatchIdentifier(batchRef)
	if bno == "" && bref == "" {
		return
	}
	if bno == "" {
		bno = bref
	}
	if bref == "" {
		bref = bno
	}
	info := activeBatchInfo{BatchNo: bno, BatchRef: bref}
	if m := strings.TrimSpace(machineID); m != "" {
		s.activeBatches.Store("m:"+m, info)
	}
	if a := strings.TrimSpace(assetID); a != "" {
		s.activeBatches.Store("a:"+a, info)
	}
}

func (s *Storage) clearActiveBatch(machineID, assetID string) {
	if m := strings.TrimSpace(machineID); m != "" {
		s.activeBatches.Delete("m:" + m)
	}
	if a := strings.TrimSpace(assetID); a != "" {
		s.activeBatches.Delete("a:" + a)
	}
}

func (s *Storage) getCachedActiveBatch(machineID, assetID string) (activeBatchInfo, bool) {
	if m := strings.TrimSpace(machineID); m != "" {
		if v, ok := s.activeBatches.Load("m:" + m); ok {
			return v.(activeBatchInfo), true
		}
	}
	if a := strings.TrimSpace(assetID); a != "" {
		if v, ok := s.activeBatches.Load("a:" + a); ok {
			return v.(activeBatchInfo), true
		}
	}
	return activeBatchInfo{}, false
}

// resolveTelemetryBatch resolves (batch_no, batch_ref_no) for telemetry payloads using:
// 1. Explicit payload fields
// 2. In-memory activeBatches cache (populated by STATUS.ACT / batch_curve / batch_program)
// 3. One-time DB fallback lookup in batch_headers / live_iw_telemetry
func (s *Storage) resolveTelemetryBatch(ctx context.Context, machineID, assetID, rawBatchNo, rawBatchRef string) (string, string) {
	bno := cleanBatchIdentifier(rawBatchNo)
	bref := cleanBatchIdentifier(rawBatchRef)

	if bno != "" && bref != "" {
		s.setActiveBatch(machineID, assetID, bno, bref)
		return bno, bref
	}

	if cached, ok := s.getCachedActiveBatch(machineID, assetID); ok {
		if bno == "" {
			bno = cached.BatchNo
		}
		if bref == "" && (bno == cached.BatchNo || bno == cached.BatchRef) {
			bref = cached.BatchRef
		}
		if bno != "" && bref != "" {
			return bno, bref
		}
	}

	if s.jetflowPool != nil {
		mKey := strings.TrimSpace(machineID)
		if bno != "" || bref != "" {
			key := bno
			if key == "" {
				key = bref
			}
			var dbBatchNo, dbBatchRef string
			err := s.jetflowPool.QueryRow(ctx, `
				SELECT COALESCE(batch_no, ''), COALESCE(batch_ref_no, '')
				FROM batch_headers
				WHERE batch_no = $1 OR batch_ref_no = $1
				ORDER BY created_at DESC NULLS LAST
				LIMIT 1;
			`, key).Scan(&dbBatchNo, &dbBatchRef)
			if err == nil {
				if bno == "" {
					bno = cleanBatchIdentifier(dbBatchNo)
				}
				if bref == "" {
					bref = cleanBatchIdentifier(dbBatchRef)
				}
			}
		} else if mKey != "" {
			if _, done := s.batchLookupDone.LoadOrStore(mKey, struct{}{}); !done {
				var liveBatch string
				err := s.jetflowPool.QueryRow(ctx, `
					SELECT COALESCE(batch_no, '')
					FROM live_iw_telemetry
					WHERE machine_id = $1;
				`, mKey).Scan(&liveBatch)
				if err == nil {
					liveBatch = cleanBatchIdentifier(liveBatch)
					if liveBatch != "" {
						var dbBatchNo, dbBatchRef string
						err2 := s.jetflowPool.QueryRow(ctx, `
							SELECT COALESCE(batch_no, ''), COALESCE(batch_ref_no, '')
							FROM batch_headers
							WHERE batch_no = $1 OR batch_ref_no = $1
							ORDER BY created_at DESC NULLS LAST
							LIMIT 1;
						`, liveBatch).Scan(&dbBatchNo, &dbBatchRef)
						if err2 == nil {
							bno = cleanBatchIdentifier(dbBatchNo)
							bref = cleanBatchIdentifier(dbBatchRef)
						}
						if bno == "" {
							bno = liveBatch
						}
					}
				}
			}
		}
	}

	if bno != "" && bref == "" {
		bref = bno
	}
	if bref != "" && bno == "" {
		bno = bref
	}
	if bno != "" || bref != "" {
		s.setActiveBatch(machineID, assetID, bno, bref)
	}
	return bno, bref
}

// ensureMachineConfigTable creates pt_smm_jetflow.machine_config if it does not exist.
func (s *Storage) ensureMachineConfigTable(ctx context.Context) error {
	_, err := s.jetflowPool.Exec(ctx, `
		CREATE TABLE IF NOT EXISTS machine_config (
			machine_no            VARCHAR(50) PRIMARY KEY,
			asset_id              VARCHAR(50) UNIQUE NOT NULL,
			controller_type       VARCHAR(100),
			capacity_kg           DOUBLE PRECISION,
			min_load_kg           DOUBLE PRECISION,
			min_fill_l            DOUBLE PRECISION,
			max_fill_l            DOUBLE PRECISION,
			min_liquor_ratio      DOUBLE PRECISION,
			max_liquor_ratio      DOUBLE PRECISION,
			max_temp_c            DOUBLE PRECISION,
			max_diff_pressure_bar DOUBLE PRECISION,
			has_stock_tank        BOOLEAN DEFAULT FALSE,
			tanks_json            JSONB DEFAULT '{}'::jsonb,
			config_hash           VARCHAR(64),
			updated_at            TIMESTAMPTZ NOT NULL DEFAULT NOW()
		);
	`)
	return err
}

// IngestMachineConfig upserts static machine capacity & tank limits into pt_smm_jetflow.machine_config.
func (s *Storage) IngestMachineConfig(ctx context.Context, p MachineConfigPayload) error {
	mNo := strings.TrimSpace(p.MachineNo)
	aid := strings.TrimSpace(p.AssetID)
	if mNo == "" || aid == "" {
		return nil
	}
	if err := s.ensureMachineConfigTable(ctx); err != nil {
		return fmt.Errorf("ensure machine_config table: %w", err)
	}

	tanks := p.TanksJSON
	if len(tanks) == 0 {
		tanks = json.RawMessage(`{}`)
	}

	_, err := s.jetflowPool.Exec(ctx, `
		INSERT INTO machine_config (
			machine_no, asset_id, controller_type,
			capacity_kg, min_load_kg, min_fill_l, max_fill_l,
			min_liquor_ratio, max_liquor_ratio, max_temp_c, max_diff_pressure_bar,
			has_stock_tank, tanks_json, config_hash, updated_at
		)
		VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13::jsonb, $14, NOW())
		ON CONFLICT (machine_no) DO UPDATE SET
			asset_id = EXCLUDED.asset_id,
			controller_type = EXCLUDED.controller_type,
			capacity_kg = EXCLUDED.capacity_kg,
			min_load_kg = EXCLUDED.min_load_kg,
			min_fill_l = EXCLUDED.min_fill_l,
			max_fill_l = EXCLUDED.max_fill_l,
			min_liquor_ratio = EXCLUDED.min_liquor_ratio,
			max_liquor_ratio = EXCLUDED.max_liquor_ratio,
			max_temp_c = EXCLUDED.max_temp_c,
			max_diff_pressure_bar = EXCLUDED.max_diff_pressure_bar,
			has_stock_tank = EXCLUDED.has_stock_tank,
			tanks_json = EXCLUDED.tanks_json,
			config_hash = EXCLUDED.config_hash,
			updated_at = NOW()
		WHERE machine_config.config_hash IS DISTINCT FROM EXCLUDED.config_hash;
	`, mNo, aid, p.ControllerType,
		p.CapacityKg, p.MinLoadKg, p.MinFillL, p.MaxFillL,
		p.MinLiquorRatio, p.MaxLiquorRatio, p.MaxTempC, p.MaxDiffPressureBar,
		p.HasStockTank, string(tanks), p.ConfigHash)
	return err
}

// IngestTelemetry processes multi-object telemetry payload into live, SCADA, and historian tables.
func (s *Storage) IngestTelemetry(ctx context.Context, p TelemetryPayload) error {
	now := p.Timestamp
	if now.IsZero() {
		now = time.Now()
	}

	explicitBatch := cleanBatchIdentifier(p.BatchNo) != "" || cleanBatchIdentifier(p.BatchRef) != ""
	batchNo, batchRef := s.resolveTelemetryBatch(ctx, p.MachineID, p.AssetID, p.BatchNo, p.BatchRef)
	p.BatchNo = batchNo
	p.BatchRef = batchRef

	// Extract primary temp if available
	var currentTemp float64
	for k, v := range p.Tags {
		if k == fmt.Sprintf("SMM.%s.MAIN_TANK.TEMPERATURE_PV", p.AssetID) || k == fmt.Sprintf("SMM.%s.CONTROLLER.IW_1_PV", p.AssetID) {
			currentTemp = v.Value
			break
		}
	}

	// 1. JSON Snapshot for live_iw_telemetry
	telemetryBytes, _ := json.Marshal(p.Tags)
	queryLive := `
		INSERT INTO live_iw_telemetry 
		(machine_id, asset_id, last_updated, connection_status, batch_no, step_no, program_no, telemetry_json)
		VALUES ($1, $2, $3, 'ONLINE', $4, $5, $6, $7)
		ON CONFLICT (machine_id) DO UPDATE SET
			asset_id = EXCLUDED.asset_id,
			last_updated = EXCLUDED.last_updated,
			connection_status = 'ONLINE',
			batch_no = COALESCE(NULLIF(EXCLUDED.batch_no, ''), live_iw_telemetry.batch_no),
			step_no = CASE WHEN EXCLUDED.step_no > 0 THEN EXCLUDED.step_no ELSE live_iw_telemetry.step_no END,
			program_no = COALESCE(NULLIF(EXCLUDED.program_no, ''), live_iw_telemetry.program_no),
			telemetry_json = EXCLUDED.telemetry_json;
	`
	_, err := s.jetflowPool.Exec(ctx, queryLive, p.MachineID, p.AssetID, now, p.BatchNo, p.StepNo, p.ProgramNo, telemetryBytes)
	if err != nil {
		s.logger.Error("Error updating live_iw_telemetry", "machine", p.MachineID, "error", err)
	}

	// 2. Update machine status & temp in machines
	if currentTemp > 0 {
		queryMachine := `
			UPDATE machines 
			SET current_temp = $1, 
			    current_batch = COALESCE(NULLIF($2, ''), current_batch),
			    current_step = CASE WHEN $3 > 0 THEN $3 ELSE current_step END,
			    last_ping_time = $4,
			    status = CASE WHEN status IS NULL OR status IN ('', 'OFFLINE') THEN 'ONLINE' ELSE status END
			WHERE machine_no = $5;
		`
		_, _ = s.jetflowPool.Exec(ctx, queryMachine, currentTemp, p.BatchNo, p.StepNo, now, p.MachineID)
	}

	// 3. Ensure tag definitions exist in pt_smm_scada.tag_definition (only for assets registered in pt_smm_scada.asset)
	var assetExists bool
	if len(p.Tags) > 0 && p.AssetID != "" {
		_ = s.scadaPool.QueryRow(ctx, "SELECT EXISTS(SELECT 1 FROM asset WHERE asset_id = $1);", p.AssetID).Scan(&assetExists)
	}
	if len(p.Tags) > 0 && assetExists {
		sortedTagNames := make([]string, 0, len(p.Tags))
		for tagName := range p.Tags {
			sortedTagNames = append(sortedTagNames, tagName)
		}
		sort.Strings(sortedTagNames)

		tagDefs := make([]scadaTagDefInput, 0, len(sortedTagNames))
		tagLatestRows := make([]scadaTagLatestInput, 0, len(sortedTagNames))
		scadaSamples := make([]scadaTelemetrySample, 0, len(sortedTagNames))

		for _, tagName := range sortedTagNames {
			metric := p.Tags[tagName]
			role := metric.Role
			if role == "" {
				role = "PV"
			}
			tagDefs = append(tagDefs, scadaTagDefInput{
				TagCode:           tagName,
				AssetID:           p.AssetID,
				SignalRole:        role,
				EngineeringUnit:   metric.Unit,
				StaleAfterSeconds: 60,
				DisplayName:       tagName,
			})
			tagLatestRows = append(tagLatestRows, scadaTagLatestInput{
				TagCode:  tagName,
				AssetID:  p.AssetID,
				Value:    metric.Value,
				SourceTS: now,
			})
			scadaSamples = append(scadaSamples, scadaTelemetrySample{
				AssetID:   p.AssetID,
				TagCode:   tagName,
				SourceTS:  now,
				Value:     metric.Value,
				GatewayID: resolveGatewayID(p.GatewayID, "da-setex-collector"),
			})
		}

		_ = s.copyUpsertTagDefinitions(ctx, tagDefs)
		if err := s.copyUpsertTagLatest(ctx, tagLatestRows); err != nil {
			s.logger.Warn("Error bulk updating tag_latest in pt_smm_scada", "error", err)
		} else {
			// Auto-promote asset from DUMMY to LIVE once live telemetry is persisted
			_, _ = s.scadaPool.Exec(ctx, "UPDATE asset SET data_source = 'LIVE', updated_at = NOW() WHERE asset_id = $1 AND data_source = 'DUMMY';", p.AssetID)
			// Trigger Jetflow asset snapshot calculation once per telemetry cycle
			_, _ = s.scadaPool.Exec(ctx, "SELECT sync_jetflow_asset_snapshot($1);", p.AssetID)
			s.kafkaProducer.PublishTagBatch(ctx, []string{p.AssetID}, len(tagLatestRows), 1)
		}

		s.insertScadaTelemetrySamples(ctx, scadaSamples)
	}

	// 3.1.1 Update SCADA asset_snapshot & batch_process_run only when telemetry explicitly carried a batch
	// (avoid creating/bumping batch_process_run from cached/fallback live_iw_telemetry when STATUS.ACT is off/stalled)
	if explicitBatch && p.BatchNo != "" && p.AssetID != "" {
		s.ensureScadaBatchAndSnapshot(ctx, p.AssetID, p.BatchNo, p.BatchRef, p.ProgramNo)
	}

	// 4. Bulk COPY historian insertion to datalog_iw_records for key process metrics
	if len(p.Tags) > 0 {
		copyRows := make([][]interface{}, 0, len(p.Tags))
		for tagName, metric := range p.Tags {
			var rawInt int
			switch v := metric.Raw.(type) {
			case float64:
				rawInt = int(v)
			case int:
				rawInt = v
			case uint16:
				rawInt = int(v)
			case uint32:
				rawInt = int(v)
			default:
				rawInt = int(metric.Value)
			}
			copyRows = append(copyRows, []interface{}{
				now, p.MachineID, p.AssetID, p.BatchNo, p.BatchRef, p.StepNo, tagName, metric.Value, rawInt, metric.Quality,
			})
		}
		if _, err := s.jetflowPool.CopyFrom(
			ctx,
			pgx.Identifier{"datalog_iw_records"},
			[]string{"time", "machine_id", "asset_id", "batch_no", "batch_ref_no", "step_no", "tag_name", "value", "raw_value", "quality"},
			pgx.CopyFromRows(copyRows),
		); err != nil {
			s.logger.Debug("Error bulk copying datalog_iw_records", "rows", len(copyRows), "error", err)
		}
	}

	return nil
}

// isKnownScadaAsset checks (with in-memory cache) whether asset_id exists in pt_smm_scada.asset.
func (s *Storage) isKnownScadaAsset(ctx context.Context, assetID string) bool {
	if assetID == "" {
		return false
	}
	if v, ok := s.knownAssets.Load(assetID); ok {
		return v.(bool)
	}
	var exists bool
	if err := s.scadaPool.QueryRow(ctx, "SELECT EXISTS(SELECT 1 FROM asset WHERE asset_id = $1);", assetID).Scan(&exists); err == nil {
		// Only permanently cache positive hits so newly registered assets are picked up
		if exists {
			s.knownAssets.Store(assetID, true)
		}
		return exists
	}
	return false
}

func (s *Storage) copyUpsertLiveTelemetry(ctx context.Context, rows [][]interface{}) error {
	if s.jetflowPool == nil || len(rows) == 0 {
		return nil
	}
	tx, err := s.jetflowPool.Begin(ctx)
	if err != nil {
		return err
	}
	defer func() { _ = tx.Rollback(ctx) }()

	if _, err := tx.Exec(ctx, `
		CREATE TEMP TABLE tmp_live_iw_telemetry ON COMMIT DROP AS
		SELECT machine_id, asset_id, last_updated, batch_no, step_no, program_no, telemetry_json
		FROM live_iw_telemetry LIMIT 0;
	`); err != nil {
		return err
	}

	if _, err := tx.CopyFrom(
		ctx,
		pgx.Identifier{"tmp_live_iw_telemetry"},
		[]string{"machine_id", "asset_id", "last_updated", "batch_no", "step_no", "program_no", "telemetry_json"},
		pgx.CopyFromRows(rows),
	); err != nil {
		return err
	}

	if _, err := tx.Exec(ctx, `
		INSERT INTO live_iw_telemetry
		(machine_id, asset_id, last_updated, connection_status, batch_no, step_no, program_no, telemetry_json)
		SELECT machine_id, asset_id, last_updated, 'ONLINE', batch_no, step_no, program_no, telemetry_json
		FROM tmp_live_iw_telemetry
		ON CONFLICT (machine_id) DO UPDATE SET
			asset_id = EXCLUDED.asset_id,
			last_updated = EXCLUDED.last_updated,
			connection_status = 'ONLINE',
			batch_no = COALESCE(NULLIF(EXCLUDED.batch_no, ''), live_iw_telemetry.batch_no),
			step_no = CASE WHEN EXCLUDED.step_no > 0 THEN EXCLUDED.step_no ELSE live_iw_telemetry.step_no END,
			program_no = COALESCE(NULLIF(EXCLUDED.program_no, ''), live_iw_telemetry.program_no),
			telemetry_json = EXCLUDED.telemetry_json;
	`); err != nil {
		return err
	}

	return tx.Commit(ctx)
}

// IngestTelemetryBatch persists a batch of telemetry payloads efficiently:
//   - Bulk-copies ALL historian rows into datalog_iw_records via pgx.CopyFrom (1 round-trip)
//   - Deduplicates latest snapshot per machine for live_iw_telemetry, machines, and pt_smm_scada.tag_latest
//   - Caches asset existence and tag_definition registrations in memory to avoid redundant writes
func (s *Storage) IngestTelemetryBatch(ctx context.Context, payloads []TelemetryPayload) error {
	if len(payloads) == 0 {
		return nil
	}

	// 1. Collect all historian rows & keep latest payload per machine_id
	latestByMachine := make(map[string]TelemetryPayload, len(payloads))
	explicitBatchByMachine := make(map[string]bool, len(payloads))
	copyRows := make([][]interface{}, 0, len(payloads)*32)
	scadaSamples := make([]scadaTelemetrySample, 0, len(payloads)*16)

	for _, p := range payloads {
		now := p.Timestamp
		if now.IsZero() {
			now = time.Now()
		}
		p.Timestamp = now
		explicitBatch := cleanBatchIdentifier(p.BatchNo) != "" || cleanBatchIdentifier(p.BatchRef) != ""
		p.BatchNo, p.BatchRef = s.resolveTelemetryBatch(ctx, p.MachineID, p.AssetID, p.BatchNo, p.BatchRef)

		if prev, ok := latestByMachine[p.MachineID]; !ok || !now.Before(prev.Timestamp) {
			latestByMachine[p.MachineID] = p
			explicitBatchByMachine[p.MachineID] = explicitBatch
		}

		knownScada := p.AssetID != "" && s.isKnownScadaAsset(ctx, p.AssetID)
		for tagName, metric := range p.Tags {
			var rawInt int
			switch v := metric.Raw.(type) {
			case float64:
				rawInt = int(v)
			case int:
				rawInt = v
			case uint16:
				rawInt = int(v)
			case uint32:
				rawInt = int(v)
			default:
				rawInt = int(metric.Value)
			}
			copyRows = append(copyRows, []interface{}{
				now, p.MachineID, p.AssetID, p.BatchNo, p.BatchRef, p.StepNo, tagName, metric.Value, rawInt, metric.Quality,
			})
			if knownScada {
				scadaSamples = append(scadaSamples, scadaTelemetrySample{
					AssetID:   p.AssetID,
					TagCode:   tagName,
					SourceTS:  now,
					Value:     metric.Value,
					GatewayID: resolveGatewayID(p.GatewayID, "da-setex-collector"),
				})
			}
		}
	}

	// 2. Bulk COPY all historian rows into datalog_iw_records in 1 round-trip
	if len(copyRows) > 0 {
		_, err := s.jetflowPool.CopyFrom(
			ctx,
			pgx.Identifier{"datalog_iw_records"},
			[]string{"time", "machine_id", "asset_id", "batch_no", "batch_ref_no", "step_no", "tag_name", "value", "raw_value", "quality"},
			pgx.CopyFromRows(copyRows),
		)
		if err != nil {
			s.logger.Warn("Error bulk copying datalog_iw_records", "rows", len(copyRows), "error", err)
		}
	}

	// 3. Bulk COPY + upsert live_iw_telemetry & update machines (deduplicated per machine)
	machineIDs := make([]string, 0, len(latestByMachine))
	for mID := range latestByMachine {
		machineIDs = append(machineIDs, mID)
	}
	sort.Strings(machineIDs)

	if len(machineIDs) > 0 {
		liveRows := make([][]interface{}, 0, len(machineIDs))
		machineBatch := &pgx.Batch{}
		queryMachine := `
			UPDATE machines
			SET current_temp = $1,
			    current_batch = COALESCE(NULLIF($2, ''), current_batch),
			    current_step = CASE WHEN $3 > 0 THEN $3 ELSE current_step END,
			    last_ping_time = $4
			WHERE machine_no = $5;
		`
		for _, mID := range machineIDs {
			p := latestByMachine[mID]
			telemetryBytes, _ := json.Marshal(p.Tags)
			liveRows = append(liveRows, []interface{}{
				p.MachineID, p.AssetID, p.Timestamp, p.BatchNo, p.StepNo, p.ProgramNo, string(telemetryBytes),
			})

			var currentTemp float64
			for k, v := range p.Tags {
				if k == fmt.Sprintf("SMM.%s.MAIN_TANK.TEMPERATURE_PV", p.AssetID) || k == fmt.Sprintf("SMM.%s.CONTROLLER.IW_1_PV", p.AssetID) {
					currentTemp = v.Value
					break
				}
			}
			if currentTemp > 0 {
				machineBatch.Queue(queryMachine, currentTemp, p.BatchNo, p.StepNo, p.Timestamp, p.MachineID)
			}
		}

		if err := s.copyUpsertLiveTelemetry(ctx, liveRows); err != nil {
			s.logger.Warn("Error bulk upserting live_iw_telemetry", "machines", len(machineIDs), "error", err)
		}
		if machineBatch.Len() > 0 {
			brMach := s.jetflowPool.SendBatch(ctx, machineBatch)
			_ = brMach.Close()
		}
	}

	// 4. Bulk COPY + upsert SCADA tag_definition (new tags only) & tag_latest (deduplicated per tag)
	defInputs := make([]scadaTagDefInput, 0)
	newDefTags := make([]string, 0)
	latestInputs := make([]scadaTagLatestInput, 0)
	syncedAssets := make([]string, 0, len(machineIDs))

	for _, mID := range machineIDs {
		p := latestByMachine[mID]
		if len(p.Tags) == 0 || !s.isKnownScadaAsset(ctx, p.AssetID) {
			continue
		}
		syncedAssets = append(syncedAssets, p.AssetID)

		sortedTags := make([]string, 0, len(p.Tags))
		for tagName := range p.Tags {
			sortedTags = append(sortedTags, tagName)
		}
		sort.Strings(sortedTags)

		for _, tagName := range sortedTags {
			metric := p.Tags[tagName]
			if _, seen := s.knownTagDefs.Load(tagName); !seen {
				role := metric.Role
				if role == "" {
					role = "PV"
				}
				defInputs = append(defInputs, scadaTagDefInput{
					TagCode:           tagName,
					AssetID:           p.AssetID,
					SignalRole:        role,
					EngineeringUnit:   metric.Unit,
					StaleAfterSeconds: 60,
					DisplayName:       tagName,
				})
				newDefTags = append(newDefTags, tagName)
			}
			latestInputs = append(latestInputs, scadaTagLatestInput{
				TagCode:  tagName,
				AssetID:  p.AssetID,
				Value:    metric.Value,
				SourceTS: p.Timestamp,
			})
		}
	}

	if len(defInputs) > 0 {
		if err := s.copyUpsertTagDefinitions(ctx, defInputs); err == nil {
			for _, tn := range newDefTags {
				s.knownTagDefs.Store(tn, struct{}{})
			}
		} else {
			s.logger.Warn("Error bulk upserting tag_definition", "count", len(newDefTags), "error", err)
		}
	}

	// Insert telemetry_sample after tag_definition is registered so FK constraints are satisfied.
	s.insertScadaTelemetrySamples(ctx, scadaSamples)

	if len(latestInputs) > 0 {
		if err := s.copyUpsertTagLatest(ctx, latestInputs); err != nil {
			s.logger.Warn("Error bulk updating tag_latest in pt_smm_scada", "error", err)
		} else if len(syncedAssets) > 0 {
			snapBatch := &pgx.Batch{}
			for _, aid := range syncedAssets {
				snapBatch.Queue("UPDATE asset SET data_source = 'LIVE', updated_at = NOW() WHERE asset_id = $1 AND data_source = 'DUMMY';", aid)
				snapBatch.Queue("SELECT sync_jetflow_asset_snapshot($1);", aid)
			}
			brSnap := s.scadaPool.SendBatch(ctx, snapBatch)
			_ = brSnap.Close()
			s.kafkaProducer.PublishTagBatch(ctx, syncedAssets, len(latestInputs), len(payloads))
		}
	}

	// 5. Sync SCADA batch_process_run & asset_snapshot only when telemetry explicitly carried a batch
	for _, mID := range machineIDs {
		p := latestByMachine[mID]
		if explicitBatchByMachine[mID] && p.BatchNo != "" && p.AssetID != "" {
			s.ensureScadaBatchAndSnapshot(ctx, p.AssetID, p.BatchNo, p.BatchRef, p.ProgramNo)
		}
	}

	return nil
}

// ensureBatchHeader auto-registers newly detected batches in batch_headers so they appear on the dashboard.
func (s *Storage) ensureBatchHeader(ctx context.Context, machineNo, batchRefNo, batchNo, programNo string) {
	ref := strings.TrimSpace(batchRefNo)
	bno := strings.TrimPrefix(strings.TrimSpace(batchNo), "LOT-")
	mach := strings.TrimSpace(machineNo)
	if ref == "" {
		ref = bno
	}
	if bno == "" {
		bno = ref
	}
	if ref == "" || mach == "" || ref == "000000" {
		return
	}

	progNum := 1
	if pVal, err := strconv.Atoi(strings.TrimSpace(programNo)); err == nil && pVal > 0 {
		progNum = pVal
	}

	recipeName := fmt.Sprintf("Program %d", progNum)

	query := `
		INSERT INTO batch_headers
		(batch_ref_no, batch_no, machine_no, program_no, recipe_name, status, fabric_weight_kg, liquor_ratio, customer)
		VALUES (
			$1, $2, $3::varchar, $4, $5, 'RUNNING',
			COALESCE((SELECT capacity_kg FROM machines WHERE machine_no = $3::varchar), 350.0),
			COALESCE((SELECT default_liquor_ratio FROM machines WHERE machine_no = $3::varchar), 8.0),
			'PT. SMM JETFLOW'
		)
		ON CONFLICT (batch_ref_no) DO UPDATE SET
			batch_no = CASE
				WHEN batch_headers.batch_no IS NULL
				  OR batch_headers.batch_no = ''
				  OR batch_headers.batch_no = batch_headers.batch_ref_no
				  OR batch_headers.batch_no LIKE 'LOT-%'
				THEN EXCLUDED.batch_no
				ELSE batch_headers.batch_no
			END;
	`
	if _, err := s.jetflowPool.Exec(ctx, query, ref, bno, mach, progNum, recipeName); err != nil {
		s.logger.Warn("Error ensuring batch_headers entry", "batch_ref", ref, "batch_no", bno, "machine", mach, "error", err)
	}
}

// ensureScadaBatchAndSnapshot syncs active batch & state into pt_smm_scada (production_batch, batch_process_run, asset_snapshot)
// so the Digital Automation (:8788) dashboard automatically detects new batches and records run history.
func (s *Storage) ensureScadaBatchAndSnapshot(ctx context.Context, assetID, batchNo, batchRef, programNo string) {
	aid := strings.TrimSpace(assetID)
	bno := strings.TrimSpace(batchNo)
	bref := strings.TrimSpace(batchRef)
	if bno == "" {
		bno = bref
	}
	if aid == "" || bno == "" || bno == "000000" {
		return
	}
	if bref == "" {
		// When called from telemetry without explicit batch_ref, check if an active/existing run already matches batch_ref = bno
		var existingBatchNo string
		if err := s.scadaPool.QueryRow(ctx, `
			SELECT batch_no FROM batch_process_run
			WHERE asset_id = $1 AND (batch_ref = $2 OR batch_no = $2)
			ORDER BY updated_at DESC LIMIT 1;
		`, aid, bno).Scan(&existingBatchNo); err == nil && existingBatchNo != "" {
			bref = bno
			bno = existingBatchNo
		}
	}

	// 1. Ensure production_batch exists (FK requirement for batch_process_run)
	_, err := s.scadaPool.Exec(ctx, `
		INSERT INTO production_batch (batch_no, batch_status, source_system, created_at, updated_at)
		VALUES ($1, 'RUNNING', 'SETEX_COLLECTOR', NOW(), NOW())
		ON CONFLICT (batch_no) DO UPDATE SET updated_at = NOW();
	`, bno)
	if err != nil {
		s.logger.Debug("Error upserting production_batch", "batch", bno, "error", err)
		return
	}

	// 2. Complete any previous RUNNING batch on this asset when a new batch starts
	_, _ = s.scadaPool.Exec(ctx, `
		UPDATE batch_process_run
		SET run_status = 'COMPLETED',
		    ended_at = COALESCE(ended_at, NOW()),
		    updated_at = NOW()
		WHERE asset_id = $1 AND run_status = 'RUNNING'
		  AND batch_no <> $2
		  AND (NULLIF($3, '') IS NULL OR (COALESCE(batch_ref, '') <> $3 AND batch_no <> $3));
	`, aid, bno, bref)

	// 3. Upsert current batch_process_run for (asset_id, batch_no/batch_ref) — never revert COMPLETED back to RUNNING
	progStr := strings.TrimSpace(programNo)
	if progStr == "" {
		progStr = "1"
	}
	recipeCode := "PROGRAM " + progStr
	_, err = s.scadaPool.Exec(ctx, `
		WITH updated AS (
			UPDATE batch_process_run
			SET batch_no = $2,
			    batch_ref = COALESCE(NULLIF($5, ''), batch_ref),
			    run_status = CASE WHEN run_status IN ('COMPLETED', 'INCOMPLETE') THEN run_status ELSE 'RUNNING' END,
			    recipe_code = COALESCE(NULLIF($3, ''), recipe_code),
			    source_updated_at = NOW(),
			    updated_at = NOW()
			WHERE asset_id = $1 AND (
				batch_no = $2
				OR (NULLIF($5, '') IS NOT NULL AND (batch_ref = $5 OR batch_no = $5))
			)
			RETURNING process_run_id
		)
		INSERT INTO batch_process_run
		(process_run_id, batch_no, batch_ref, asset_id, process_type, recipe_code, run_status, started_at, source_system, source_updated_at, created_at, updated_at, payload_json)
		SELECT gen_random_uuid(), $2, NULLIF($5, ''), $1, 'jetflow', $3, 'RUNNING', NOW(), 'SETEX_COLLECTOR', NOW(), NOW(), NOW(),
		       jsonb_build_object('program_no', $4::text)
		WHERE NOT EXISTS (SELECT 1 FROM updated)
		  AND EXISTS (SELECT 1 FROM asset WHERE asset_id = $1);
	`, aid, bno, recipeCode, progStr, bref)
	if err != nil {
		s.logger.Debug("Error upserting batch_process_run", "asset", aid, "batch", bno, "error", err)
	}

	// 4. Update asset_snapshot.batch_no & machine_state (keep 'idle' if COMPLETED, 'ftp_unreachable' if INCOMPLETE)
	_, _ = s.scadaPool.Exec(ctx, `
		UPDATE asset_snapshot
		SET batch_no = $2,
		    machine_state = CASE
		        WHEN EXISTS (SELECT 1 FROM batch_process_run WHERE asset_id = $1 AND batch_no = $2 AND run_status = 'COMPLETED')
		        THEN 'idle'
		        WHEN EXISTS (SELECT 1 FROM batch_process_run WHERE asset_id = $1 AND batch_no = $2 AND run_status = 'INCOMPLETE')
		        THEN 'ftp_unreachable'
		        ELSE 'running'
		    END,
		    connected = TRUE,
		    updated_at = NOW()
		WHERE asset_id = $1;
	`, aid, bno)
}

// markScadaBatchCompleted marks a finished batch as COMPLETED across pt_smm_scada (batch_process_run,
// production_batch, asset_snapshot) and pt_smm_jetflow (batch_headers) when Program End is detected.
func (s *Storage) markScadaBatchCompleted(ctx context.Context, assetID, batchNo, batchRef string, endedAt time.Time) {
	aid := strings.TrimSpace(assetID)
	bno := strings.TrimSpace(batchNo)
	bref := strings.TrimSpace(batchRef)
	if aid == "" || bno == "" || bno == "000000" {
		return
	}
	if endedAt.IsZero() {
		endedAt = time.Now()
	}

	_, _ = s.scadaPool.Exec(ctx, `
		UPDATE batch_process_run
		SET run_status = 'COMPLETED',
		    ended_at = GREATEST(COALESCE(ended_at, $3), $3),
		    progress_percent = 100.00,
		    source_updated_at = NOW(),
		    updated_at = NOW()
		WHERE asset_id = $1 AND (batch_no = $2 OR (NULLIF($4, '') IS NOT NULL AND batch_ref = $4))
		  AND (run_status <> 'COMPLETED' OR ended_at IS NULL OR ended_at < $3);
	`, aid, bno, endedAt, bref)

	_, _ = s.scadaPool.Exec(ctx, `
		UPDATE production_batch
		SET batch_status = 'COMPLETED',
		    updated_at = NOW()
		WHERE batch_no = $1 AND batch_status <> 'COMPLETED';
	`, bno)

	_, _ = s.scadaPool.Exec(ctx, `
		UPDATE asset_snapshot
		SET machine_state = 'idle',
		    progress_percent = 100.00,
		    updated_at = NOW()
		WHERE asset_id = $1;
	`, aid)

	_, _ = s.jetflowPool.Exec(ctx, `
		UPDATE batch_headers
		SET status = 'COMPLETED'
		WHERE (batch_ref_no = $1 OR batch_no = $1) AND status <> 'COMPLETED';
	`, bno)
}

func (s *Storage) markScadaBatchIncomplete(ctx context.Context, assetID, batchNo, batchRef, reason string) {
	aid := strings.TrimSpace(assetID)
	bno := strings.TrimSpace(batchNo)
	bref := strings.TrimSpace(batchRef)
	if aid == "" || bno == "" || bno == "000000" {
		return
	}

	_, _ = s.scadaPool.Exec(ctx, `
		UPDATE batch_process_run
		SET run_status = 'INCOMPLETE',
		    payload_json = COALESCE(payload_json, '{}'::jsonb) || jsonb_build_object('ftp_error', $4::text),
		    source_updated_at = NOW(),
		    updated_at = NOW()
		WHERE asset_id = $1 AND (batch_no = $2 OR (NULLIF($3, '') IS NOT NULL AND batch_ref = $3))
		  AND run_status = 'RUNNING';
	`, aid, bno, bref, strings.TrimSpace(reason))

	_, _ = s.scadaPool.Exec(ctx, `
		UPDATE asset_snapshot
		SET machine_state = 'ftp_unreachable',
		    connected = FALSE,
		    updated_at = NOW()
		WHERE asset_id = $1;
	`, aid)
}

// completeActiveScadaBatches closes any still-active (RUNNING or INCOMPLETE) batch_process_run
// rows for an asset when STATUS.ACT confirms the machine is IDLE with no active batch.
func (s *Storage) completeActiveScadaBatches(ctx context.Context, assetID, machineID string, endedAt time.Time) {
	aid := strings.TrimSpace(assetID)
	if aid == "" {
		return
	}
	if endedAt.IsZero() {
		endedAt = time.Now()
	}

	if s.scadaPool != nil {
		rows, err := s.scadaPool.Query(ctx, `
			UPDATE batch_process_run
			SET run_status = 'COMPLETED',
			    ended_at = COALESCE(ended_at, $2),
			    source_updated_at = NOW(),
			    updated_at = NOW()
			WHERE asset_id = $1
			  AND run_status IN ('RUNNING', 'INCOMPLETE')
			RETURNING batch_no;
		`, aid, endedAt)
		if err == nil {
			var closedBatches []string
			for rows.Next() {
				var bno string
				if scanErr := rows.Scan(&bno); scanErr == nil && strings.TrimSpace(bno) != "" {
					closedBatches = append(closedBatches, strings.TrimSpace(bno))
				}
			}
			rows.Close()

			for _, bno := range closedBatches {
				_, _ = s.scadaPool.Exec(ctx, `
					UPDATE production_batch pb
					SET batch_status = 'COMPLETED',
					    updated_at = NOW()
					WHERE pb.batch_no = $1
					  AND pb.batch_status <> 'COMPLETED'
					  AND NOT EXISTS (
						  SELECT 1 FROM batch_process_run bpr
						  WHERE bpr.batch_no = pb.batch_no
						    AND bpr.run_status IN ('RUNNING', 'INCOMPLETE')
					  );
				`, bno)
			}
		}
	}

	mach := strings.TrimSpace(machineID)
	if s.jetflowPool != nil && mach != "" {
		_, _ = s.jetflowPool.Exec(ctx, `
			UPDATE batch_headers
			SET status = 'COMPLETED'
			WHERE UPPER(machine_no) = UPPER($1) AND UPPER(status) = 'RUNNING';
		`, mach)
	}
}

func normalizeStatusBatchNo(raw string) string {
	b := strings.TrimSpace(raw)
	switch strings.ToUpper(b) {
	case "", "000000", "UNKNOWN", "-":
		return ""
	default:
		return b
	}
}

func resolveStatusPair(p StatusPayload) (string, string) {
	ms := strings.ToUpper(strings.TrimSpace(p.MachineState))
	switch ms {
	case "FTP_UNREACHABLE":
		return "FTP_UNREACHABLE", "ftp_unreachable"
	case "IDLE":
		return "IDLE", "idle"
	case "PAUSED":
		return "PAUSED", "paused"
	}
	if p.IsProgramEnd > 0 {
		return "IDLE", "idle"
	}
	if p.IsPaused > 0 {
		return "PAUSED", "paused"
	}
	if normalizeStatusBatchNo(p.BatchNo) == "" && p.IsRunning == 0 {
		return "IDLE", "idle"
	}
	if p.ConnectionStatus == "ONLINE" {
		return "RUNNING", "running"
	}
	return "", ""
}

// IngestStatus updates machine status across tables.
func (s *Storage) IngestStatus(ctx context.Context, p StatusPayload) error {
	now := p.Timestamp
	if now.IsZero() {
		now = time.Now()
	}

	queryLive := `
		INSERT INTO live_iw_telemetry 
		(machine_id, asset_id, last_updated, connection_status, batch_no, step_no, program_no)
		VALUES ($1, $2, $3, $4, $5, $6, $7)
		ON CONFLICT (machine_id) DO UPDATE SET
			asset_id = EXCLUDED.asset_id,
			last_updated = EXCLUDED.last_updated,
			connection_status = EXCLUDED.connection_status,
			batch_no = COALESCE(NULLIF(EXCLUDED.batch_no, ''), live_iw_telemetry.batch_no),
			step_no = CASE WHEN EXCLUDED.step_no > 0 THEN EXCLUDED.step_no ELSE live_iw_telemetry.step_no END,
			program_no = COALESCE(NULLIF(EXCLUDED.program_no, ''), live_iw_telemetry.program_no);
	`
	_, _ = s.jetflowPool.Exec(ctx, queryLive, p.MachineID, p.AssetID, now, p.ConnectionStatus, p.BatchNo, p.StepNo, p.ProgramNo)

	cleanBatch := normalizeStatusBatchNo(p.BatchNo)

	// Update machine current_batch, step & live status in machines table
	machineStatus, scadaState := resolveStatusPair(p)
	queryMachine := `
		UPDATE machines
		SET current_batch = COALESCE(NULLIF($1, ''), current_batch),
		    current_step = CASE WHEN $2 > 0 THEN $2 ELSE current_step END,
		    last_ping_time = $3,
		    status = COALESCE(NULLIF($4, ''), status)
		WHERE machine_no = $5;
	`
	_, _ = s.jetflowPool.Exec(ctx, queryMachine, cleanBatch, p.StepNo, now, machineStatus, p.MachineID)

	// Auto-register new batch in batch_headers (pt_smm_jetflow) and SCADA tables (pt_smm_scada)
	if cleanBatch != "" {
		s.setActiveBatch(p.MachineID, p.AssetID, cleanBatch, p.BatchRef)
		s.ensureBatchHeader(ctx, p.MachineID, p.BatchRef, cleanBatch, p.ProgramNo)
		if p.ConnectionStatus == "ONLINE" {
			s.ensureScadaBatchAndSnapshot(ctx, p.AssetID, cleanBatch, p.BatchRef, p.ProgramNo)
		}
	} else if scadaState == "idle" && p.AssetID != "" {
		s.clearActiveBatch(p.MachineID, p.AssetID)
		s.completeActiveScadaBatches(ctx, p.AssetID, p.MachineID, now)
		_, _ = s.scadaPool.Exec(ctx, `
			UPDATE asset_snapshot
			SET machine_state = 'idle',
			    connected = $2,
			    updated_at = NOW()
			WHERE asset_id = $1;
		`, strings.TrimSpace(p.AssetID), p.ConnectionStatus == "ONLINE")
	}

	// Mark batch COMPLETED immediately when STATUS.ACT reports Program End or FTP failed at Program End
	if (p.IsProgramEnd > 0 || strings.EqualFold(p.BatchCompletionStatus, "COMPLETED")) && p.AssetID != "" && cleanBatch != "" {
		s.markScadaBatchCompleted(ctx, p.AssetID, cleanBatch, p.BatchRef, now)
	} else if strings.EqualFold(p.BatchCompletionStatus, "INCOMPLETE") && p.AssetID != "" && cleanBatch != "" {
		s.markScadaBatchIncomplete(ctx, p.AssetID, cleanBatch, p.BatchRef, p.ErrorDetail)
	} else if p.ConnectionStatus == "ONLINE" && (machineStatus == "RUNNING" || machineStatus == "PAUSED") && p.AssetID != "" && cleanBatch != "" {
		// Recover INCOMPLETE or premature COMPLETED -> RUNNING when FTP/STATUS.ACT confirms the batch is actively running/paused
		aid := strings.TrimSpace(p.AssetID)
		bno := cleanBatch
		bref := strings.TrimSpace(p.BatchRef)
		_, _ = s.scadaPool.Exec(ctx, `
			UPDATE batch_process_run
			SET run_status = 'RUNNING',
			    ended_at = NULL,
			    updated_at = NOW()
			WHERE asset_id = $1 AND (batch_no = $2 OR (NULLIF($3, '') IS NOT NULL AND batch_ref = $3))
			  AND run_status IN ('INCOMPLETE', 'COMPLETED');
		`, aid, bno, bref)
		_, _ = s.scadaPool.Exec(ctx, `
			UPDATE production_batch
			SET batch_status = 'RUNNING',
			    updated_at = NOW()
			WHERE batch_no = $1 AND batch_status = 'COMPLETED';
		`, bno)
		if scadaState != "" {
			_, _ = s.scadaPool.Exec(ctx, `
				UPDATE asset_snapshot
				SET batch_no = $2,
				    machine_state = $3,
				    connected = TRUE,
				    updated_at = NOW()
				WHERE asset_id = $1;
			`, aid, bno, scadaState)
		}
	}

	// Update lightweight SCADA step & machine run-state tags from STATUS.ACT
	if p.AssetID != "" {
		s.upsertScadaRunStateTags(ctx, p, now)
	}

	// Update batch_process_run.payload_json with program_code/program_name and embed operator interventions into program[]
	if p.ConnectionStatus == "ONLINE" && p.AssetID != "" && p.BatchNo != "" {
		s.syncScadaBatchMetaAndInterventions(ctx, p, now)
	}

	return nil
}

// upsertScadaRunStateTags writes step_no + STATUS.ACT run-state indicators (RUN_ST, PAUSE_ST,
// PROGRAM_END_ST, RUN_MODE_CODE, BLOCK_STATE, ACTIVE_FUNCTION_CODE) into pt_smm_scada.tag_definition
// & tag_latest without clobbering live_iw_telemetry.telemetry_json from da-setex-collector.
func (s *Storage) upsertScadaRunStateTags(ctx context.Context, p StatusPayload, ts time.Time) {
	aid := strings.TrimSpace(p.AssetID)
	if aid == "" {
		return
	}
	var assetExists bool
	_ = s.scadaPool.QueryRow(ctx, "SELECT EXISTS(SELECT 1 FROM asset WHERE asset_id = $1);", aid).Scan(&assetExists)
	if !assetExists {
		return
	}

	type runTagSpec struct {
		code string
		role string
		unit string
		disp string
		val  float64
	}
	specs := make([]runTagSpec, 0, 8)
	if p.StepNo > 0 {
		specs = append(specs,
			runTagSpec{fmt.Sprintf("SMM.%s.MACHINE.PROCESS_STEP_CODE", aid), "PV", "step", "Process Step Code", float64(p.StepNo)},
			runTagSpec{fmt.Sprintf("SMM.%s.PROCESS.STEP_CODE", aid), "PV", "step", "Process Step Code", float64(p.StepNo)},
		)
	}
	// Only write run-state tags when STATUS.ACT provided run_mode_code or block_state
	if p.RunModeCode > 0 || p.BlockState > 0 || p.MachineState != "" {
		specs = append(specs,
			runTagSpec{fmt.Sprintf("SMM.%s.MACHINE.RUN_ST", aid), "ST", "", "Machine Running Status (STATUS.ACT)", float64(p.IsRunning)},
			runTagSpec{fmt.Sprintf("SMM.%s.MACHINE.PAUSE_ST", aid), "ST", "", "Machine Pause/Break Status (STATUS.ACT)", float64(p.IsPaused)},
			runTagSpec{fmt.Sprintf("SMM.%s.MACHINE.PROGRAM_END_ST", aid), "ST", "", "Machine Program End/Idle Status (STATUS.ACT)", float64(p.IsProgramEnd)},
			runTagSpec{fmt.Sprintf("SMM.%s.MACHINE.RUN_MODE_CODE", aid), "ST", "", "Controller Run Mode Code (0x0018: 3=RUN,4=BREAK,6=END)", float64(p.RunModeCode)},
			runTagSpec{fmt.Sprintf("SMM.%s.MACHINE.BLOCK_STATE", aid), "ST", "", "Active Process Block State (35=ACTIVE,5=IDLE)", float64(p.BlockState)},
			runTagSpec{fmt.Sprintf("SMM.%s.MACHINE.ACTIVE_FUNCTION_CODE", aid), "PV", "", "Active Step Function ID (STATUS.ACT)", float64(p.FunctionCode)},
		)
	}
	if len(specs) == 0 {
		return
	}

	defInputs := make([]scadaTagDefInput, 0, len(specs))
	latestInputs := make([]scadaTagLatestInput, 0, len(specs))
	runSamples := make([]scadaTelemetrySample, 0, len(specs))
	for _, sp := range specs {
		defInputs = append(defInputs, scadaTagDefInput{
			TagCode:           sp.code,
			AssetID:           aid,
			SignalRole:        sp.role,
			EngineeringUnit:   sp.unit,
			StaleAfterSeconds: 600,
			DisplayName:       sp.disp,
		})
		latestInputs = append(latestInputs, scadaTagLatestInput{
			TagCode:  sp.code,
			AssetID:  aid,
			Value:    sp.val,
			SourceTS: ts,
		})
		runSamples = append(runSamples, scadaTelemetrySample{
			AssetID:   aid,
			TagCode:   sp.code,
			SourceTS:  ts,
			Value:     sp.val,
			GatewayID: resolveGatewayID(p.GatewayID, "da-batch-worker"),
		})
	}
	_ = s.copyUpsertTagDefinitions(ctx, defInputs)
	_ = s.copyUpsertTagLatest(ctx, latestInputs)
	s.insertScadaTelemetrySamples(ctx, runSamples)

	// Sync asset_snapshot.machine_state accurately from STATUS.ACT / FTP fallback state
	if p.RunModeCode > 0 || p.BlockState > 0 || p.MachineState != "" {
		_, mState := resolveStatusPair(p)
		if mState != "" {
			_, _ = s.scadaPool.Exec(ctx, `
				UPDATE asset_snapshot
				SET machine_state = $2,
				    connected = $3,
				    updated_at = NOW()
				WHERE asset_id = $1;
			`, aid, mState, p.ConnectionStatus == "ONLINE")
		}
	}
	_, _ = s.scadaPool.Exec(ctx, "SELECT sync_jetflow_asset_snapshot($1);", aid)
}

func formatScadaParamValue(val float64, unit string) string {
	var numStr string
	if math.Abs(val-math.Round(val)) < 1e-6 {
		numStr = strconv.FormatInt(int64(math.Round(val)), 10)
	} else {
		numStr = strconv.FormatFloat(math.Round(val*100)/100, 'f', -1, 64)
	}
	u := strings.TrimSpace(unit)
	if u != "" {
		return numStr + " " + u
	}
	return numStr
}

func toIntVal(v interface{}) int {
	switch x := v.(type) {
	case float64:
		return int(math.Round(x))
	case int:
		return x
	case int64:
		return int(x)
	case json.Number:
		if i, err := x.Int64(); err == nil {
			return int(i)
		}
	}
	return 0
}

func toFloatVal(v interface{}) float64 {
	switch x := v.(type) {
	case float64:
		return x
	case int:
		return float64(x)
	case int64:
		return float64(x)
	}
	return 0
}

// mergeInterventionsIntoProgram embeds detected STATUS.ACT operator interventions directly into
// program[].slots[].params[].interventions (and program[].step_interventions for step jumps).
// Returns updated JSON, total intervention count across the program, and whether any new event was appended.
func isSameOrRecentTS(tsA, tsB string, windowSec float64) bool {
	if tsA == tsB {
		return true
	}
	parseAny := func(s string) (time.Time, bool) {
		s = strings.TrimSpace(s)
		if s == "" {
			return time.Time{}, false
		}
		if t, err := time.Parse(time.RFC3339, s); err == nil {
			return t, true
		}
		if t, err := time.Parse("2006-01-02T15:04:05", s); err == nil {
			return t, true
		}
		return time.Time{}, false
	}
	t1, ok1 := parseAny(tsA)
	t2, ok2 := parseAny(tsB)
	if !ok1 || !ok2 {
		return false
	}
	return math.Abs(t1.Sub(t2).Seconds()) <= windowSec
}

func hasStepIntervention(existingList []interface{}, typ string, fromStep, toStep int, detectedAt string) bool {
	for _, item := range existingList {
		m, ok := item.(map[string]interface{})
		if !ok {
			continue
		}
		if m["type"] == typ && toIntVal(m["from_step"]) == fromStep && toIntVal(m["to_step"]) == toStep {
			if isSameOrRecentTS(fmt.Sprint(m["detected_at"]), detectedAt, 120) {
				return true
			}
		}
	}
	return false
}

func mergeInterventionsIntoProgram(programRaw json.RawMessage, events []ActInterventionEvent) (json.RawMessage, int, bool) {
	if len(programRaw) == 0 || len(events) == 0 {
		return programRaw, 0, false
	}

	var steps []map[string]interface{}
	if err := json.Unmarshal(programRaw, &steps); err != nil || len(steps) == 0 {
		return programRaw, 0, false
	}

	changedAny := false

	for _, ev := range events {
		// Find target step by step["no"] == ev.StepNo
		var targetStep map[string]interface{}
		for _, st := range steps {
			if toIntVal(st["no"]) == ev.StepNo {
				targetStep = st
				break
			}
		}
		if targetStep == nil {
			continue
		}

		// Step-level intervention (jump / skip)
		if ev.Type == "STEP_JUMP_BACK" || ev.Type == "STEP_SKIP_FORWARD" {
			existingList, _ := targetStep["step_interventions"].([]interface{})
			// Deduplicate against all recorded step interventions (exact match or within 120s window)
			if hasStepIntervention(existingList, ev.Type, ev.FromStep, ev.ToStep, ev.DetectedAt) {
				continue
			}
			entry := map[string]interface{}{
				"type":        ev.Type,
				"detected_at": ev.DetectedAt,
				"from_step":   ev.FromStep,
				"to_step":     ev.ToStep,
				"alarm_code":  ev.AlarmCode,
			}
			targetStep["step_interventions"] = append(existingList, entry)
			targetStep["has_intervention"] = true
			changedAny = true

			// On STEP_JUMP_BACK, also mark the destination step (to_step) as repeated
			if ev.Type == "STEP_JUMP_BACK" && ev.ToStep > 0 {
				for _, destStep := range steps {
					if toIntVal(destStep["no"]) == ev.ToStep {
						destIv, _ := destStep["step_interventions"].([]interface{})
						if !hasStepIntervention(destIv, "STEP_REPEATED", ev.FromStep, ev.ToStep, ev.DetectedAt) {
							destStep["step_interventions"] = append(destIv, map[string]interface{}{
								"type":        "STEP_REPEATED",
								"detected_at": ev.DetectedAt,
								"from_step":   ev.FromStep,
								"to_step":     ev.ToStep,
								"alarm_code":  ev.AlarmCode,
							})
							prevRep := toIntVal(destStep["repeat_count"])
							newRep := prevRep + 1
							destStep["is_repeated"] = true
							destStep["repeat_count"] = newRep
							if curRun := toIntVal(destStep["run_count"]); curRun < newRep+1 {
								destStep["run_count"] = newRep + 1
							}
							destStep["has_intervention"] = true
						}
						break
					}
				}
			}
			continue
		}

		// Parameter-level intervention -> match program[].slots[] & params[]
		slotsRaw, _ := targetStep["slots"].([]interface{})
		var targetSlot map[string]interface{}
		targetSlotNo := ev.Slot
		if targetSlotNo <= 0 {
			targetSlotNo = 1
		}
		for _, sObj := range slotsRaw {
			sm, ok := sObj.(map[string]interface{})
			if !ok {
				continue
			}
			if toIntVal(sm["slot"]) == targetSlotNo {
				targetSlot = sm
				break
			}
		}
		if targetSlot == nil && len(slotsRaw) > 0 {
			if sm, ok := slotsRaw[0].(map[string]interface{}); ok {
				targetSlot = sm
			}
		}
		if targetSlot == nil {
			continue
		}

		paramsRaw, _ := targetSlot["params"].([]interface{})
		var targetParam map[string]interface{}

		// 1. Prefer exact name match (case-insensitive)
		evNameLow := strings.ToLower(strings.TrimSpace(ev.ParameterName))
		if evNameLow != "" {
			for _, pObj := range paramsRaw {
				pm, ok := pObj.(map[string]interface{})
				if !ok {
					continue
				}
				pNameLow := strings.ToLower(strings.TrimSpace(fmt.Sprint(pm["name"])))
				if pNameLow == evNameLow {
					targetParam = pm
					break
				}
			}
		}
		// 2. Fallback to param_index
		if targetParam == nil && ev.ParamIndex >= 0 && ev.ParamIndex < len(paramsRaw) {
			if pm, ok := paramsRaw[ev.ParamIndex].(map[string]interface{}); ok {
				targetParam = pm
			}
		}
		if targetParam == nil {
			continue
		}

		existingIv, _ := targetParam["interventions"].([]interface{})
		// Deduplicate against all recorded interventions (last item unconditionally, earlier items if same/recent timestamp)
		isDupParam := false
		for idx, item := range existingIv {
			ivMap, ok := item.(map[string]interface{})
			if !ok {
				continue
			}
			if math.Abs(toFloatVal(ivMap["after"])-ev.After) < 0.01 &&
				math.Abs(toFloatVal(ivMap["before"])-ev.Before) < 0.01 &&
				toIntVal(ivMap["alarm_code"]) == ev.AlarmCode {
				if idx == len(existingIv)-1 || isSameOrRecentTS(fmt.Sprint(ivMap["detected_at"]), ev.DetectedAt, 120) {
					isDupParam = true
					break
				}
			}
		}
		if isDupParam {
			continue
		}

		entry := map[string]interface{}{
			"detected_at": ev.DetectedAt,
			"before":      ev.Before,
			"after":       ev.After,
			"delta":       ev.Delta,
			"unit":        ev.Unit,
			"alarm_code":  ev.AlarmCode,
		}
		targetParam["interventions"] = append(existingIv, entry)
		targetParam["changed"] = true
		targetParam["actual_value"] = formatScadaParamValue(ev.After, ev.Unit)
		targetStep["has_intervention"] = true
		changedAny = true
	}

	if !changedAny {
		return programRaw, countProgramInterventions(steps), false
	}

	outBytes, err := json.Marshal(steps)
	if err != nil {
		return programRaw, 0, false
	}
	return json.RawMessage(outBytes), countProgramInterventions(steps), true
}

func countProgramInterventions(steps []map[string]interface{}) int {
	total := 0
	for _, st := range steps {
		if si, ok := st["step_interventions"].([]interface{}); ok {
			total += len(si)
		}
		if slots, ok := st["slots"].([]interface{}); ok {
			for _, sObj := range slots {
				if sm, ok := sObj.(map[string]interface{}); ok {
					if params, ok := sm["params"].([]interface{}); ok {
						for _, pObj := range params {
							if pm, ok := pObj.(map[string]interface{}); ok {
								if iv, ok := pm["interventions"].([]interface{}); ok {
									total += len(iv)
								}
							}
						}
					}
				}
			}
		}
	}
	return total
}

// preserveProgramInterventions copies any existing param/step interventions from existingProgramRaw
// into incomingProgramRaw so periodic IngestBatchProgram refreshes never wipe operator intervention history.
func preserveProgramInterventions(existingProgramRaw, incomingProgramRaw json.RawMessage) (json.RawMessage, int) {
	if len(existingProgramRaw) == 0 || len(incomingProgramRaw) == 0 {
		return incomingProgramRaw, 0
	}
	var existingSteps, incomingSteps []map[string]interface{}
	if err := json.Unmarshal(existingProgramRaw, &existingSteps); err != nil || len(existingSteps) == 0 {
		return incomingProgramRaw, 0
	}
	if err := json.Unmarshal(incomingProgramRaw, &incomingSteps); err != nil || len(incomingSteps) == 0 {
		return incomingProgramRaw, 0
	}

	existingByNo := make(map[int]map[string]interface{}, len(existingSteps))
	for _, st := range existingSteps {
		if no := toIntVal(st["no"]); no > 0 {
			existingByNo[no] = st
		}
	}

	mergedAny := false
	for _, incSt := range incomingSteps {
		no := toIntVal(incSt["no"])
		exSt, ok := existingByNo[no]
		if !ok {
			continue
		}
		if si, ok := exSt["step_interventions"].([]interface{}); ok && len(si) > 0 {
			incSt["step_interventions"] = si
			incSt["has_intervention"] = true
			mergedAny = true
		}
		if exRep := toIntVal(exSt["repeat_count"]); exRep > 0 {
			incRep := toIntVal(incSt["repeat_count"])
			if exRep > incRep {
				incSt["is_repeated"] = true
				incSt["repeat_count"] = exRep
				if curRun := toIntVal(incSt["run_count"]); curRun < exRep+1 {
					incSt["run_count"] = exRep + 1
				}
				mergedAny = true
			}
			if _, hasRuns := incSt["runs"]; !hasRuns {
				if exRuns, ok := exSt["runs"]; ok {
					incSt["runs"] = exRuns
					mergedAny = true
				}
			}
		}

		// Index existing slots by slot number
		exSlotsRaw, _ := exSt["slots"].([]interface{})
		exSlotMap := make(map[int]map[string]interface{}, len(exSlotsRaw))
		for _, sObj := range exSlotsRaw {
			if sm, ok := sObj.(map[string]interface{}); ok {
				exSlotMap[toIntVal(sm["slot"])] = sm
			}
		}

		incSlotsRaw, _ := incSt["slots"].([]interface{})
		for _, sObj := range incSlotsRaw {
			incSlot, ok := sObj.(map[string]interface{})
			if !ok {
				continue
			}
			exSlot, ok := exSlotMap[toIntVal(incSlot["slot"])]
			if !ok {
				continue
			}
			exParamsRaw, _ := exSlot["params"].([]interface{})
			exParamByName := make(map[string]map[string]interface{}, len(exParamsRaw))
			for _, pObj := range exParamsRaw {
				if pm, ok := pObj.(map[string]interface{}); ok {
					exParamByName[strings.ToLower(strings.TrimSpace(fmt.Sprint(pm["name"])))] = pm
				}
			}

			incParamsRaw, _ := incSlot["params"].([]interface{})
			for pIdx, pObj := range incParamsRaw {
				incP, ok := pObj.(map[string]interface{})
				if !ok {
					continue
				}
				pKey := strings.ToLower(strings.TrimSpace(fmt.Sprint(incP["name"])))
				exP := exParamByName[pKey]
				if exP == nil && pIdx < len(exParamsRaw) {
					exP, _ = exParamsRaw[pIdx].(map[string]interface{})
				}
				if exP == nil {
					continue
				}
				if iv, ok := exP["interventions"].([]interface{}); ok && len(iv) > 0 {
					incP["interventions"] = iv
					incP["changed"] = true
					if av, ok := exP["actual_value"]; ok {
						incP["actual_value"] = av
					}
					incSt["has_intervention"] = true
					mergedAny = true
				}
			}
		}
	}

	totalCount := countProgramInterventions(incomingSteps)
	if !mergedAny {
		return incomingProgramRaw, totalCount
	}
	outBytes, err := json.Marshal(incomingSteps)
	if err != nil {
		return incomingProgramRaw, totalCount
	}
	return json.RawMessage(outBytes), totalCount
}

func extractRepeatedSteps(programRaw json.RawMessage) ([]map[string]interface{}, int) {
	if len(programRaw) == 0 {
		return nil, 0
	}
	var steps []map[string]interface{}
	if err := json.Unmarshal(programRaw, &steps); err != nil {
		return nil, 0
	}
	var repeated []map[string]interface{}
	totalRepeats := 0
	for _, st := range steps {
		repCnt := toIntVal(st["repeat_count"])
		runCnt := toIntVal(st["run_count"])
		if repCnt <= 0 && runCnt > 1 {
			repCnt = runCnt - 1
		}
		if repCnt <= 0 {
			continue
		}
		if runCnt <= repCnt {
			runCnt = repCnt + 1
		}
		item := map[string]interface{}{
			"step_no":      toIntVal(st["no"]),
			"step_name":    fmt.Sprint(st["step"]),
			"run_count":    runCnt,
			"repeat_count": repCnt,
		}
		if actMin, ok := st["actual_min"]; ok {
			item["total_actual_min"] = actMin
		}
		if runs, ok := st["runs"]; ok {
			item["runs"] = runs
		}
		repeated = append(repeated, item)
		totalRepeats += repCnt
	}
	return repeated, totalRepeats
}

// syncScadaBatchMetaAndInterventions updates batch_process_run.payload_json with program_code/program_name
// and embeds operator intervention events directly inside program[].slots[].params[] ONLY when changes occur.
func (s *Storage) syncScadaBatchMetaAndInterventions(ctx context.Context, p StatusPayload, now time.Time) {
	aid := strings.TrimSpace(p.AssetID)
	bno := strings.TrimSpace(p.BatchNo)
	bref := strings.TrimSpace(p.BatchRef)
	if aid == "" || bno == "" || bno == "000000" {
		return
	}

	pCode := strings.TrimSpace(p.ProgramCode)
	pName := strings.TrimSpace(p.ProgramName)
	hasIntervents := len(p.InterventionEvents) > 0

	if pCode == "" && pName == "" && !hasIntervents {
		return
	}

	var existingCode, existingName string
	var existingProgRaw []byte
	err := s.scadaPool.QueryRow(ctx, `
		SELECT COALESCE(payload_json->>'program_code', ''),
		       COALESCE(payload_json->>'program_name', ''),
		       payload_json->'program'
		FROM batch_process_run
		WHERE asset_id = $1 AND (batch_no = $2 OR (NULLIF($3, '') IS NOT NULL AND batch_ref = $3))
		LIMIT 1;
	`, aid, bno, bref).Scan(&existingCode, &existingName, &existingProgRaw)
	if err != nil {
		return
	}

	patch := make(map[string]interface{})
	if pCode != "" && pCode != existingCode {
		patch["program_code"] = pCode
	}
	if pName != "" && pName != existingName {
		patch["program_name"] = pName
	}

	newInterventAdded := false
	if hasIntervents && len(existingProgRaw) > 0 {
		updatedProg, totalCount, changed := mergeInterventionsIntoProgram(json.RawMessage(existingProgRaw), p.InterventionEvents)
		if changed {
			patch["program"] = updatedProg
			patch["intervent_active"] = 1
			patch["intervention_count"] = totalCount
			if repSteps, totalRep := extractRepeatedSteps(updatedProg); totalRep > 0 {
				patch["repeated_steps"] = repSteps
				patch["total_step_repeats"] = totalRep
			}
			newInterventAdded = true
		}
	}

	if len(patch) == 0 {
		return
	}

	patchBytes, err := json.Marshal(patch)
	if err != nil {
		return
	}

	_, err = s.scadaPool.Exec(ctx, `
		UPDATE batch_process_run
		SET payload_json = COALESCE(payload_json, '{}'::jsonb) || $3::jsonb,
		    source_updated_at = NOW(),
		    updated_at = NOW()
		WHERE asset_id = $1 AND (batch_no = $2 OR (NULLIF($4, '') IS NOT NULL AND batch_ref = $4));
	`, aid, bno, patchBytes, bref)
	if err != nil {
		s.logger.Warn("Error updating batch_process_run payload_json from STATUS.ACT", "asset", aid, "batch", bno, "error", err)
		return
	}

	if newInterventAdded {
		s.upsertScadaInterventTag(ctx, aid, 1, now)
	}
}

// upsertScadaStepTag writes live step_no from da-batch-worker into pt_smm_scada.tag_latest
// for both MACHINE.PROCESS_STEP_CODE and PROCESS.STEP_CODE, then refreshes asset_snapshot.
func (s *Storage) upsertScadaStepTag(ctx context.Context, assetID string, stepNo int, ts time.Time) {
	aid := strings.TrimSpace(assetID)
	if aid == "" || stepNo <= 0 {
		return
	}
	var assetExists bool
	_ = s.scadaPool.QueryRow(ctx, "SELECT EXISTS(SELECT 1 FROM asset WHERE asset_id = $1);", aid).Scan(&assetExists)
	if !assetExists {
		return
	}
	stepTags := []string{
		fmt.Sprintf("SMM.%s.MACHINE.PROCESS_STEP_CODE", aid),
		fmt.Sprintf("SMM.%s.PROCESS.STEP_CODE", aid),
	}
	stepDefs := make([]scadaTagDefInput, 0, len(stepTags))
	stepLatest := make([]scadaTagLatestInput, 0, len(stepTags))
	stepSamples := make([]scadaTelemetrySample, 0, len(stepTags))
	for _, tc := range stepTags {
		stepDefs = append(stepDefs, scadaTagDefInput{
			TagCode:           tc,
			AssetID:           aid,
			SignalRole:        "PV",
			EngineeringUnit:   "step",
			StaleAfterSeconds: 600,
			DisplayName:       tc,
		})
		stepLatest = append(stepLatest, scadaTagLatestInput{
			TagCode:  tc,
			AssetID:  aid,
			Value:    float64(stepNo),
			SourceTS: ts,
		})
		stepSamples = append(stepSamples, scadaTelemetrySample{
			AssetID:   aid,
			TagCode:   tc,
			SourceTS:  ts,
			Value:     float64(stepNo),
			GatewayID: "da-batch-worker",
		})
	}
	_ = s.copyUpsertTagDefinitions(ctx, stepDefs)
	_ = s.copyUpsertTagLatest(ctx, stepLatest)
	s.insertScadaTelemetrySamples(ctx, stepSamples)
	_, _ = s.scadaPool.Exec(ctx, "SELECT sync_jetflow_asset_snapshot($1);", aid)
}

	// IngestBatchCurve stores parsed PR<batch>.LOG curve points into datalog_cyclic_records.
func (s *Storage) IngestBatchCurve(ctx context.Context, p BatchCurvePayload) error {
	if len(p.Points) == 0 {
		return nil
	}

	machineNo := strings.TrimSpace(p.MachineID)
	if machineNo == "" && len(p.Points) > 0 {
		machineNo = strings.TrimSpace(p.Points[0].MachineNo)
	}
	batchRef := cleanBatchIdentifier(p.BatchRef)
	if batchRef == "" && len(p.Points) > 0 {
		batchRef = cleanBatchIdentifier(p.Points[0].BatchRefNo)
	}
	batchNo := cleanBatchIdentifier(p.BatchNo)
	if batchNo == "" {
		batchNo = batchRef
	}
	if batchRef == "" {
		batchRef = batchNo
	}
	s.setActiveBatch(machineNo, p.AssetID, batchNo, batchRef)
	s.ensureBatchHeader(ctx, machineNo, batchRef, batchNo, "")

	// Bulk COPY + upsert points into datalog_cyclic_records (deduplicated on conflict key)
	type cyclicKey struct {
		ts        int64
		machineNo string
		batchRef  string
	}
	dedupPoints := make(map[cyclicKey]CyclicPoint, len(p.Points))
	orderedKeys := make([]cyclicKey, 0, len(p.Points))
	for _, pt := range p.Points {
		ptRef := cleanBatchIdentifier(pt.BatchRefNo)
		if ptRef == "" {
			ptRef = batchRef
		}
		pt.BatchRefNo = ptRef
		k := cyclicKey{ts: pt.LogTimestamp.UnixNano(), machineNo: pt.MachineNo, batchRef: ptRef}
		if _, exists := dedupPoints[k]; !exists {
			orderedKeys = append(orderedKeys, k)
		}
		dedupPoints[k] = pt
	}

	copyRows := make([][]interface{}, 0, len(orderedKeys))
	for _, k := range orderedKeys {
		pt := dedupPoints[k]
		copyRows = append(copyRows, []interface{}{
			pt.LogTimestamp, pt.MachineNo, pt.BatchRefNo, batchNo,
			pt.TempPV, pt.TempSP, pt.TempPT100T2,
			pt.PumpSpeedPercent, pt.ReelSpeedMPM, pt.VesselPressureBar,
			pt.StepNo, pt.RawDigitalBits,
		})
	}

	if len(copyRows) > 0 {
		tx, err := s.jetflowPool.Begin(ctx)
		if err != nil {
			s.logger.Error("Failed starting tx for batch curve", "error", err)
			return err
		}
		defer func() { _ = tx.Rollback(ctx) }()

		if _, err := tx.Exec(ctx, `
			CREATE TEMP TABLE tmp_datalog_cyclic_records ON COMMIT DROP AS
			SELECT log_timestamp, machine_no, batch_ref_no, batch_no, temp_pv, temp_sp, temp_pt100_t2,
			       pump_speed_percent, reel_speed_mpm, vessel_pressure_bar, step_no, raw_digital_bits
			FROM datalog_cyclic_records LIMIT 0;
		`); err != nil {
			s.logger.Error("Failed creating temp table for batch curve", "error", err)
			return err
		}

		if _, err := tx.CopyFrom(
			ctx,
			pgx.Identifier{"tmp_datalog_cyclic_records"},
			[]string{
				"log_timestamp", "machine_no", "batch_ref_no", "batch_no",
				"temp_pv", "temp_sp", "temp_pt100_t2",
				"pump_speed_percent", "reel_speed_mpm", "vessel_pressure_bar",
				"step_no", "raw_digital_bits",
			},
			pgx.CopyFromRows(copyRows),
		); err != nil {
			s.logger.Error("Failed bulk copying batch curve", "rows", len(copyRows), "error", err)
			return err
		}

		if _, err := tx.Exec(ctx, `
			INSERT INTO datalog_cyclic_records
			(log_timestamp, machine_no, batch_ref_no, batch_no, temp_pv, temp_sp, temp_pt100_t2, pump_speed_percent, reel_speed_mpm, vessel_pressure_bar, step_no, raw_digital_bits)
			SELECT log_timestamp, machine_no, batch_ref_no, batch_no, temp_pv, temp_sp, temp_pt100_t2, pump_speed_percent, reel_speed_mpm, vessel_pressure_bar, step_no, raw_digital_bits
			FROM tmp_datalog_cyclic_records
			ON CONFLICT (log_timestamp, machine_no, batch_ref_no) DO UPDATE SET
				batch_no = COALESCE(NULLIF(EXCLUDED.batch_no, ''), datalog_cyclic_records.batch_no),
				temp_pv = EXCLUDED.temp_pv,
				temp_sp = EXCLUDED.temp_sp,
				temp_pt100_t2 = EXCLUDED.temp_pt100_t2,
				pump_speed_percent = EXCLUDED.pump_speed_percent,
				reel_speed_mpm = EXCLUDED.reel_speed_mpm,
				vessel_pressure_bar = EXCLUDED.vessel_pressure_bar,
				step_no = EXCLUDED.step_no,
				raw_digital_bits = EXCLUDED.raw_digital_bits;
		`); err != nil {
			s.logger.Error("Failed merging batch curve", "rows", len(copyRows), "error", err)
			return err
		}

		if err := tx.Commit(ctx); err != nil {
			s.logger.Error("Failed committing batch curve", "error", err)
			return err
		}
	}

	// Sync batch_curve metrics (Option B: non-overlapping tags) into pt_smm_scada.telemetry_sample & batch_process_run
	aid := strings.TrimSpace(p.AssetID)
	if aid != "" && s.isKnownScadaAsset(ctx, aid) {
		if batchNo != "" {
			s.ensureScadaBatchAndSnapshot(ctx, aid, batchNo, batchRef, "")
		}
		s.ensureScadaTagDefinitions(ctx, aid, []struct {
			code string
			role string
			unit string
		}{
			{fmt.Sprintf("SMM.%s.MAIN_TANK.TEMPERATURE_SV", aid), "SV", "°C"},
			{fmt.Sprintf("SMM.%s.MAIN_TANK.TEMPERATURE_T2_PV", aid), "PV", "°C"},
			{fmt.Sprintf("SMM.%s.CIRCULATION_PUMP.SPEED_PV", aid), "PV", "%"},
			{fmt.Sprintf("SMM.%s.REEL.SPEED_PV", aid), "PV", "m/min"},
			{fmt.Sprintf("SMM.%s.VESSEL.PRESSURE_PV", aid), "PV", "bar"},
		})
		curveKey := aid + "|" + batchRef
		var afterTS time.Time
		if v, ok := s.lastCurveTS.Load(curveKey); ok {
			afterTS = v.(time.Time)
		}
		samples, maxTS := buildBatchCurveScadaSamples(aid, p.Points, afterTS)
		if len(samples) > 0 {
			if gw := strings.TrimSpace(p.GatewayID); gw != "" {
				for i := range samples {
					samples[i].GatewayID = gw
				}
			}
			s.insertScadaTelemetrySamples(ctx, samples)
			s.lastCurveTS.Store(curveKey, maxTS)
		}
	}

	return nil
}

func parseWIBTimestamp(raw string) *time.Time {
	s := strings.TrimSpace(raw)
	if s == "" {
		return nil
	}
	loc, locErr := time.LoadLocation("Asia/Jakarta")
	if locErr != nil {
		loc = time.FixedZone("WIB", 7*3600)
	}
	for _, layout := range []string{time.RFC3339, "2006-01-02T15:04:05", "2006-01-02 15:04:05"} {
		var parsed time.Time
		var parseErr error
		if layout == time.RFC3339 {
			parsed, parseErr = time.Parse(layout, s)
		} else {
			parsed, parseErr = time.ParseInLocation(layout, s, loc)
		}
		if parseErr == nil && !parsed.IsZero() && parsed.Year() >= 2000 && parsed.Before(time.Now().Add(24*time.Hour)) {
			return &parsed
		}
	}
	return nil
}

func isValidAlarmCode(code string) bool {
	c := strings.TrimSpace(code)
	return c != "" && c != "0" && c != "65535"
}

func isValidAlarmTS(t time.Time) bool {
	return !t.IsZero() && t.Year() >= 2000 && t.Year() <= 2100
}

func filterValidBatchAlarms(alarms []BatchAlarmMeta) []BatchAlarmMeta {
	if len(alarms) == 0 {
		return nil
	}
	out := make([]BatchAlarmMeta, 0, len(alarms))
	for _, al := range alarms {
		if !isValidAlarmCode(al.AlarmCode) {
			continue
		}
		if parseWIBTimestamp(al.AlarmTimestamp) == nil {
			continue
		}
		out = append(out, al)
	}
	return out
}

func extractProgramStepBounds(programRaw json.RawMessage) (*time.Time, *time.Time) {
	if len(programRaw) == 0 {
		return nil, nil
	}
	var steps []struct {
		StartedAt string `json:"started_at"`
		EndedAt   string `json:"ended_at"`
	}
	if err := json.Unmarshal(programRaw, &steps); err != nil {
		return nil, nil
	}
	var minTS, maxTS *time.Time
	for _, st := range steps {
		if ts := parseWIBTimestamp(st.StartedAt); ts != nil {
			if minTS == nil || ts.Before(*minTS) {
				t := *ts
				minTS = &t
			}
		}
		for _, candidate := range []string{st.EndedAt, st.StartedAt} {
			if ts := parseWIBTimestamp(candidate); ts != nil {
				if maxTS == nil || ts.After(*maxTS) {
					t := *ts
					maxTS = &t
				}
			}
		}
	}
	return minTS, maxTS
}

func extractMaxProgramStepTS(programRaw json.RawMessage) *time.Time {
	_, maxTS := extractProgramStepBounds(programRaw)
	return maxTS
}

// IngestBatchProgram stores parsed PRG recipe steps into pt_smm_scada.batch_process_run.payload_json
// and refreshes asset_snapshot so "Tabel proses" on /process/jetflow/:assetId renders the live recipe.
func (s *Storage) IngestBatchProgram(ctx context.Context, p BatchProgramPayload) error {
	aid := strings.TrimSpace(p.AssetID)
	bno := strings.TrimSpace(p.BatchNo)
	bref := strings.TrimSpace(p.BatchRef)
	if aid == "" || bno == "" || bno == "000000" || len(p.Program) == 0 {
		return nil
	}

	// Ensure parent production_batch and batch_process_run rows exist
	s.setActiveBatch("", aid, bno, bref)
	s.ensureScadaBatchAndSnapshot(ctx, aid, bno, bref, p.ProgramNo)

	// Persist BatchInfo metadata (customer, fabric, color, order_no, weight, liquor, parameters) into pt_smm_scada.production_batch & pt_smm_jetflow.batch_headers
	if p.BatchInfo != nil {
		bi := p.BatchInfo
		biBytes, _ := json.Marshal(bi)
		valOrZero := func(v *float64) float64 {
			if v == nil {
				return 0
			}
			return *v
		}
		_, _ = s.scadaPool.Exec(ctx, `
			UPDATE production_batch
			SET customer_name = COALESCE(NULLIF($2, ''), customer_name),
			    fabric_type = COALESCE(NULLIF($3, ''), fabric_type),
			    external_reference = COALESCE(NULLIF($4, ''), external_reference),
			    payload_json = COALESCE(payload_json, '{}'::jsonb) || $5::jsonb,
			    source_updated_at = NOW(),
			    updated_at = NOW()
			WHERE batch_no = $1;
		`, bno, bi.CustomerName, bi.FabricType, bi.OrderNo, biBytes)

		_, _ = s.jetflowPool.Exec(ctx, `
			UPDATE batch_headers
			SET batch_no = CASE
			        WHEN batch_no IS NULL OR batch_no = '' OR batch_no = batch_ref_no OR batch_no LIKE 'LOT-%'
			        THEN $1
			        ELSE batch_no
			    END,
			    customer = COALESCE(NULLIF($2, ''), customer),
			    article = COALESCE(NULLIF($3, ''), article),
			    color_name = COALESCE(NULLIF($4, ''), color_name),
			    color_shade = COALESCE(NULLIF($4, ''), color_shade),
			    recipe_name = COALESCE(NULLIF($5, ''), recipe_name),
			    fabric_weight_kg = CASE WHEN $7 > 0 THEN $7 ELSE fabric_weight_kg END,
			    liquor_ratio = CASE WHEN $8 > 0 THEN $8 ELSE liquor_ratio END,
			    total_water_l = CASE WHEN $9 > 0 THEN $9 ELSE total_water_l END,
			    fabric_length = CASE WHEN $10 > 0 THEN $10 ELSE fabric_length END,
			    parameters_json = COALESCE(NULLIF($11, ''), parameters_json)
			WHERE (NULLIF($6, '') IS NOT NULL AND batch_ref_no = $6)
			   OR batch_ref_no = $1
			   OR batch_no = $1;
		`, bno, bi.CustomerName, bi.FabricType, bi.ColorName, bi.ProgramName, bref,
			valOrZero(bi.WeightKg), valOrZero(bi.LiquorRatio), valOrZero(bi.WaterVolumeL), valOrZero(bi.LengthM), string(biBytes))
	}

	var progress float64
	if p.TotalSteps > 0 && p.CurrentStep > 0 {
		progress = float64(p.CurrentStep) / float64(p.TotalSteps) * 100.0
		if progress > 100.0 {
			progress = 100.0
		}
	}

	recipeCode := strings.TrimSpace(p.ProgramName)
	if recipeCode == "" {
		recipeCode = "PROGRAM " + strings.TrimSpace(p.ProgramNo)
	}

	// Preserve any STATUS.ACT operator interventions already embedded in batch_process_run.payload_json->'program'
	var existingProgRaw []byte
	_ = s.scadaPool.QueryRow(ctx, `
		SELECT payload_json->'program'
		FROM batch_process_run
		WHERE asset_id = $1 AND (batch_no = $2 OR (NULLIF($3, '') IS NOT NULL AND batch_ref = $3))
		LIMIT 1;
	`, aid, bno, bref).Scan(&existingProgRaw)

	mergedProgram, preservedIvCount := preserveProgramInterventions(json.RawMessage(existingProgRaw), p.Program)
	effectiveInterventActive := p.InterventActive
	if preservedIvCount > 0 {
		effectiveInterventActive = 1
	}

	payloadObj := map[string]interface{}{
		"program":         mergedProgram,
		"program_no":      p.ProgramNo,
		"program_file":    p.ProgramFile,
		"program_source":  p.ProgramSource,
		"total_steps":     p.TotalSteps,
		"current_step":    p.CurrentStep,
		"progress_basis":  "step_ratio",
		"program_read_at": time.Now().UTC().Format(time.RFC3339),
	}
	if strings.TrimSpace(p.ProgramName) != "" {
		payloadObj["program_name"] = strings.TrimSpace(p.ProgramName)
	}
	if p.BatchInfo != nil {
		payloadObj["batch_info"] = p.BatchInfo
		if strings.TrimSpace(p.BatchInfo.ProgramCode) != "" {
			payloadObj["program_code"] = strings.TrimSpace(p.BatchInfo.ProgramCode)
		}
	}
	if preservedIvCount > 0 {
		payloadObj["intervention_count"] = preservedIvCount
	}
	if repSteps, totalRep := extractRepeatedSteps(mergedProgram); totalRep > 0 {
		payloadObj["repeated_steps"] = repSteps
		payloadObj["total_step_repeats"] = totalRep
	}
	if p.HasPRLog {
		if p.OperatorTimeline != nil {
			payloadObj["operator_timeline"] = p.OperatorTimeline
		} else {
			payloadObj["operator_timeline"] = []OperatorEventItem{}
		}
		if p.SetpointOverrides != nil {
			payloadObj["setpoint_overrides"] = p.SetpointOverrides
		} else {
			payloadObj["setpoint_overrides"] = []OperatorEventItem{}
		}
		validBatchAlarms := filterValidBatchAlarms(p.BatchAlarms)
		if validBatchAlarms != nil {
			payloadObj["batch_alarms"] = validBatchAlarms
		} else {
			payloadObj["batch_alarms"] = []BatchAlarmMeta{}
		}
	} else {
		if len(p.OperatorTimeline) > 0 {
			payloadObj["operator_timeline"] = p.OperatorTimeline
		}
		if len(p.SetpointOverrides) > 0 {
			payloadObj["setpoint_overrides"] = p.SetpointOverrides
		}
		if validBatchAlarms := filterValidBatchAlarms(p.BatchAlarms); len(validBatchAlarms) > 0 {
			payloadObj["batch_alarms"] = validBatchAlarms
		}
	}
	if p.BatchSummary != nil {
		payloadObj["batch_summary"] = p.BatchSummary
	}
	payloadObj["intervent_active"] = effectiveInterventActive
	payloadBytes, err := json.Marshal(payloadObj)
	if err != nil {
		return err
	}

	minStepTS, maxStepTS := extractProgramStepBounds(p.Program)
	var actualStartedAt *time.Time
	if p.BatchInfo != nil && strings.TrimSpace(p.BatchInfo.StartedAt) != "" {
		actualStartedAt = parseWIBTimestamp(p.BatchInfo.StartedAt)
	}
	if actualStartedAt == nil {
		actualStartedAt = minStepTS
	}

	_, err = s.scadaPool.Exec(ctx, `
		UPDATE batch_process_run
		SET recipe_code = COALESCE(NULLIF($3, ''), recipe_code),
		    progress_percent = ROUND($4::numeric, 2),
		    payload_json = COALESCE(payload_json, '{}'::jsonb) || $5::jsonb,
		    started_at = COALESCE($7, started_at),
		    ended_at = CASE
		        WHEN run_status = 'COMPLETED' AND $8::timestamptz IS NOT NULL
		        THEN GREATEST(COALESCE(ended_at, $8), $8)
		        ELSE ended_at
		    END,
		    source_updated_at = NOW(),
		    updated_at = NOW()
		WHERE asset_id = $1 AND (batch_no = $2 OR (NULLIF($6, '') IS NOT NULL AND batch_ref = $6));
	`, aid, bno, recipeCode, progress, payloadBytes, bref, actualStartedAt, maxStepTS)
	if err != nil {
		return err
	}

	// Upsert SMM.<ASSET_ID>.HMI.INTERVENT_ST (1 = ada intervensi, 0 = normal) ke pt_smm_scada
	s.upsertScadaInterventTag(ctx, aid, p.InterventActive, time.Now())

	// Persist operator interventions, PR alarms, and batch consumptions into pt_smm_jetflow
	s.persistBatchAuditToJetflow(ctx, p)

	_, _ = s.scadaPool.Exec(ctx, `
		UPDATE asset_snapshot
		SET progress_percent = ROUND($2::numeric, 2),
		    updated_at = NOW()
		WHERE asset_id = $1;
	`, aid, progress)

	// If PR<batch>.LOG indicates batch has ended, mark batch_process_run & production_batch COMPLETED
	if p.BatchSummary != nil && p.BatchSummary.BatchEnded {
		endTS := time.Now()
		if maxStepTS != nil {
			endTS = *maxStepTS
		}
		s.markScadaBatchCompleted(ctx, aid, bno, bref, endTS)
	}

	if p.CurrentStep > 0 {
		s.upsertScadaStepTag(ctx, aid, p.CurrentStep, time.Now())
	} else {
		_, _ = s.scadaPool.Exec(ctx, "SELECT sync_jetflow_asset_snapshot($1);", aid)
	}
	return nil
}

// upsertScadaInterventTag writes SMM.<ASSET_ID>.HMI.INTERVENT_ST (1 or 0) into pt_smm_scada tag_definition & tag_latest.
func (s *Storage) upsertScadaInterventTag(ctx context.Context, assetID string, interventActive int, ts time.Time) {
	aid := strings.TrimSpace(assetID)
	if aid == "" {
		return
	}
	var assetExists bool
	_ = s.scadaPool.QueryRow(ctx, "SELECT EXISTS(SELECT 1 FROM asset WHERE asset_id = $1);", aid).Scan(&assetExists)
	if !assetExists {
		return
	}
	tagCode := fmt.Sprintf("SMM.%s.HMI.INTERVENT_ST", aid)
	val := 0.0
	if interventActive > 0 {
		val = 1.0
	}
	_, _ = s.scadaPool.Exec(ctx, `
		INSERT INTO tag_definition (tag_code, asset_id, signal_role, engineering_unit, source_status, active, created_at, stale_after_seconds, freshness_mode, display_name)
		VALUES ($1, $2, 'ST', '', 'LIVE', TRUE, NOW(), 600, 'TAG_TIMESTAMP', 'Intervensi HMI Operator')
		ON CONFLICT (tag_code) DO UPDATE SET asset_id = EXCLUDED.asset_id, signal_role = 'ST';
	`, tagCode, aid)
	_, _ = s.scadaPool.Exec(ctx, `
		INSERT INTO tag_latest (tag_code, asset_id, value_number, quality, source_ts, ingested_at, updated_at, message_id)
		VALUES ($1, $2, $3, 'GOOD', $4, NOW(), NOW(), gen_random_uuid())
		ON CONFLICT (tag_code) DO UPDATE SET
			value_number = EXCLUDED.value_number,
			quality = 'GOOD',
			source_ts = EXCLUDED.source_ts,
			ingested_at = NOW(),
			updated_at = NOW(),
			message_id = gen_random_uuid()
		WHERE EXCLUDED.source_ts >= tag_latest.source_ts;
	`, tagCode, aid, val, ts)
	s.insertScadaTelemetrySamples(ctx, []scadaTelemetrySample{{
		AssetID:   aid,
		TagCode:   tagCode,
		SourceTS:  ts,
		Value:     val,
		GatewayID: "da-batch-worker",
	}})
}

// persistBatchAuditToJetflow stores PR.LOG operator interventions, alarms, and batch consumption totals idempotently.
func (s *Storage) persistBatchAuditToJetflow(ctx context.Context, p BatchProgramPayload) {
	mNo := strings.TrimSpace(p.MachineNo)
	bNo := strings.TrimSpace(p.BatchNo)
	if mNo == "" || bNo == "" {
		return
	}

	// 1. Operator interventions (pauses, manual stops, step jumps/skips, call-off waits, setpoint overrides)
	for _, ev := range p.OperatorTimeline {
		if ev.Type == "ALARM_ACTIVE" {
			continue
		}
		evTS, err := time.Parse("2006-01-02T15:04:05", ev.TS)
		if err != nil {
			evTS = time.Now()
		}
		paramName := ev.ParameterName
		if paramName == "" {
			paramName = ev.Type
		}
		unit := ev.Unit
		vBefore := ev.ValueBefore
		vAfter := ev.ValueAfter
		delta := ev.Delta
		if ev.Type == "STEP_JUMP_BACK" || ev.Type == "STEP_SKIP_FORWARD" {
			unit = "step"
			vBefore = float64(ev.FromStep)
			vAfter = float64(ev.ToStep)
			delta = vAfter - vBefore
		} else if ev.Type == "CALL_OFF_WAIT" {
			unit = "s"
			vAfter = float64(ev.WaitSec)
			delta = float64(ev.WaitSec)
		}
		rawJSON, _ := json.Marshal(ev)
		_, _ = s.jetflowPool.Exec(ctx, `
			INSERT INTO operator_interventions
			(machine_no, batch_no, step_no, timestamp, trigger_source, function_id, parameter_name, unit, value_before, value_after, delta, notes, raw_details)
			SELECT $1, $2, $3, $4, 'PR_LOG', $5, $6, $7, $8, $9, $10, $11, $12
			WHERE NOT EXISTS (
				SELECT 1 FROM operator_interventions
				WHERE machine_no = $1 AND batch_no = $2 AND timestamp = $4 AND parameter_name = $6
			);
		`, mNo, bNo, ev.StepNo, evTS, ev.FuncID, paramName, unit, vBefore, vAfter, delta, ev.Detail, string(rawJSON))
	}

	// 2. Alarms from PR.LOG evt=4
	for _, al := range filterValidBatchAlarms(p.BatchAlarms) {
		alTS := parseWIBTimestamp(al.AlarmTimestamp)
		if alTS == nil {
			continue
		}
		var clearedPtr *time.Time
		if al.ClearedAt != nil && *al.ClearedAt != "" {
			clearedPtr = parseWIBTimestamp(*al.ClearedAt)
		}
		_, _ = s.jetflowPool.Exec(ctx, `
			INSERT INTO datalog_alarms
			(batch_ref_no, machine_no, alarm_timestamp, alarm_code, alarm_text, step_no, operator_id, severity, cleared_at)
			SELECT $1, $2, $3, $4, $5, $6, 0, $7, $8
			WHERE NOT EXISTS (
				SELECT 1 FROM datalog_alarms
				WHERE batch_ref_no = $1 AND machine_no = $2 AND alarm_timestamp = $3 AND alarm_code = $4
			);
		`, bNo, mNo, *alTS, al.AlarmCode, al.AlarmText, al.StepNo, al.Severity, clearedPtr)
		if clearedPtr != nil {
			_, _ = s.jetflowPool.Exec(ctx, `
				UPDATE datalog_alarms
				SET cleared_at = COALESCE(cleared_at, $5)
				WHERE batch_ref_no = $1 AND machine_no = $2 AND alarm_timestamp = $3 AND alarm_code = $4 AND cleared_at IS NULL;
			`, bNo, mNo, *alTS, al.AlarmCode, *clearedPtr)
		}
	}

	// 3. Batch consumption summary from PR.LOG evt=10 (when water/steam/power totals are present)
	if p.BatchSummary != nil && (p.BatchSummary.WaterL > 0 || p.BatchSummary.SteamKg > 0 || p.BatchSummary.PowerKwh > 0) {
		rawSum, _ := json.Marshal(p.BatchSummary)
		res, err := s.jetflowPool.Exec(ctx, `
			UPDATE batch_consumptions
			SET water_liters = $3, power_kwh = $4, steam_kg = $5, recorded_at = NOW(), raw_counters = $6
			WHERE batch_ref_no = $1 AND machine_no = $2;
		`, bNo, mNo, p.BatchSummary.WaterL, p.BatchSummary.PowerKwh, p.BatchSummary.SteamKg, string(rawSum))
		if err == nil && res.RowsAffected() == 0 {
			_, _ = s.jetflowPool.Exec(ctx, `
				INSERT INTO batch_consumptions (batch_ref_no, machine_no, recorded_at, water_liters, power_kwh, steam_kg, runtime_minutes, raw_counters)
				VALUES ($1, $2, NOW(), $3, $4, $5, 0, $6);
			`, bNo, mNo, p.BatchSummary.WaterL, p.BatchSummary.PowerKwh, p.BatchSummary.SteamKg, string(rawSum))
		}
	}

	// 4. Mirror PR.LOG audit data (summary, alarms, operator timeline) into pt_smm_scada
	aid := strings.TrimSpace(p.AssetID)
	bref := strings.TrimSpace(p.BatchRef)
	if aid != "" && s.scadaPool != nil && s.isKnownScadaAsset(ctx, aid) {
		if p.BatchSummary != nil {
			sumPatch, _ := json.Marshal(map[string]interface{}{"batch_summary": p.BatchSummary})
			_, _ = s.scadaPool.Exec(ctx, `
				UPDATE batch_process_run
				SET payload_json = COALESCE(payload_json, '{}'::jsonb) || $3::jsonb,
				    source_updated_at = NOW(),
				    updated_at = NOW()
				WHERE asset_id = $1 AND (batch_no = $2 OR (NULLIF($4, '') IS NOT NULL AND batch_ref = $4));
			`, aid, bNo, sumPatch, bref)
		}

		for _, al := range filterValidBatchAlarms(p.BatchAlarms) {
			alTS := parseWIBTimestamp(al.AlarmTimestamp)
			if alTS == nil {
				continue
			}
			sev := strings.ToUpper(strings.TrimSpace(al.Severity))
			if sev == "" {
				sev = "WARNING"
			}
			state := "ACTIVE"
			var clearedPtr *time.Time
			if al.ClearedAt != nil && *al.ClearedAt != "" {
				if ct := parseWIBTimestamp(*al.ClearedAt); ct != nil {
					clearedPtr = ct
					state = "CLEARED"
				}
			}
			_, _ = s.scadaPool.Exec(ctx, `
				INSERT INTO alarm_event (
					alarm_event_id, asset_id, batch_no, severity, event_state,
					alarm_code, title, detail, occurred_at, cleared_at, source_ts,
					created_at, event_class, alarm_source
				)
				VALUES (
					gen_random_uuid(), $1, NULLIF($2, ''), $3, $4,
					$5, $6, $7, $8, $9, $8,
					NOW(), 'BATCH_ALARM', 'PR_LOG'
				)
				ON CONFLICT (asset_id, batch_no, alarm_code, occurred_at) WHERE (event_class = 'BATCH_ALARM')
				DO UPDATE SET
					cleared_at = COALESCE(alarm_event.cleared_at, EXCLUDED.cleared_at),
					event_state = CASE WHEN COALESCE(alarm_event.cleared_at, EXCLUDED.cleared_at) IS NOT NULL THEN 'CLEARED' ELSE alarm_event.event_state END;
			`, aid, bNo, sev, state, al.AlarmCode, fmt.Sprintf("Alarm #%s", al.AlarmCode), al.AlarmText, *alTS, clearedPtr)
		}

		// Auto-close any lingering ACTIVE batch alarms when the batch has ended
		if p.BatchSummary != nil && p.BatchSummary.BatchEnded && bNo != "" {
			_, _ = s.scadaPool.Exec(ctx, `
				UPDATE alarm_event
				SET cleared_at = COALESCE(cleared_at, NOW()),
				    event_state = 'CLEARED'
				WHERE asset_id = $1 AND batch_no = $2
				  AND event_class = 'BATCH_ALARM'
				  AND COALESCE(event_state, 'ACTIVE') <> 'CLEARED';
			`, aid, bNo)
		}

		for _, ev := range p.OperatorTimeline {
			if ev.Type == "ALARM_ACTIVE" {
				continue
			}
			evTS, err := time.Parse("2006-01-02T15:04:05", ev.TS)
			if err != nil {
				continue
			}
			title := ev.ParameterName
			if title == "" {
				title = ev.Type
			}
			rawJSON, _ := json.Marshal(ev)
			_, _ = s.scadaPool.Exec(ctx, `
				INSERT INTO machine_activity_event (
					event_id, asset_id, process_type, category, event_title,
					reason_text, batch_no, start_time, end_time, duration_seconds,
					status, source_channel, metadata
				)
				SELECT gen_random_uuid(), $1, 'JETFLOW', 'PRODUCTION', $2,
				       $3, NULLIF($4, ''), $5, $5, 0,
				       'RESOLVED', 'PR_LOG', $6::jsonb
				WHERE NOT EXISTS (
					SELECT 1 FROM machine_activity_event
					WHERE asset_id = $1 AND category = 'PRODUCTION' AND event_title = $2
					  AND start_time = $5 AND source_channel = 'PR_LOG'
				);
			`, aid, title, ev.Detail, bNo, evTS, string(rawJSON))
		}
	}
}

// IngestAlarms stores parsed alarm records into datalog_alarms and mirrors them into pt_smm_scada.alarm_event.
func (s *Storage) IngestAlarms(ctx context.Context, p AlarmsPayload) error {
	validAlarms := make([]AlarmItem, 0, len(p.Alarms))
	for _, a := range p.Alarms {
		if !isValidAlarmCode(a.AlarmCode) || !isValidAlarmTS(a.AlarmTimestamp) {
			continue
		}
		validAlarms = append(validAlarms, a)
	}
	if len(validAlarms) == 0 {
		return nil
	}

	alarmRows := make([][]interface{}, 0, len(validAlarms))
	for _, a := range validAlarms {
		alarmRows = append(alarmRows, []interface{}{
			a.BatchRefNo, a.MachineNo, a.AlarmTimestamp,
			a.AlarmCode, a.AlarmText, a.StepNo, a.OperatorID, a.Severity, a.ClearedAt,
		})
	}

	tx, err := s.jetflowPool.Begin(ctx)
	if err != nil {
		return err
	}
	defer func() { _ = tx.Rollback(ctx) }()

	if _, err := tx.Exec(ctx, `
		CREATE TEMP TABLE tmp_datalog_alarms ON COMMIT DROP AS
		SELECT batch_ref_no, machine_no, alarm_timestamp, alarm_code, alarm_text, step_no, operator_id, severity, cleared_at
		FROM datalog_alarms LIMIT 0;
	`); err != nil {
		return err
	}

	if _, err := tx.CopyFrom(
		ctx,
		pgx.Identifier{"tmp_datalog_alarms"},
		[]string{"batch_ref_no", "machine_no", "alarm_timestamp", "alarm_code", "alarm_text", "step_no", "operator_id", "severity", "cleared_at"},
		pgx.CopyFromRows(alarmRows),
	); err != nil {
		return err
	}

	if _, err := tx.Exec(ctx, `
		INSERT INTO datalog_alarms
		(batch_ref_no, machine_no, alarm_timestamp, alarm_code, alarm_text, step_no, operator_id, severity, cleared_at)
		SELECT DISTINCT ON (t.batch_ref_no, t.machine_no, t.alarm_timestamp, t.alarm_code)
		       t.batch_ref_no, t.machine_no, t.alarm_timestamp, t.alarm_code, t.alarm_text, t.step_no, t.operator_id, t.severity, t.cleared_at
		FROM tmp_datalog_alarms t
		WHERE NOT EXISTS (
			SELECT 1 FROM datalog_alarms d
			WHERE d.batch_ref_no = t.batch_ref_no AND d.machine_no = t.machine_no
			  AND d.alarm_timestamp = t.alarm_timestamp AND d.alarm_code = t.alarm_code
		);
	`); err != nil {
		return err
	}

	if _, err := tx.Exec(ctx, `
		UPDATE datalog_alarms d
		SET cleared_at = COALESCE(d.cleared_at, t.cleared_at)
		FROM tmp_datalog_alarms t
		WHERE d.batch_ref_no = t.batch_ref_no AND d.machine_no = t.machine_no
		  AND d.alarm_timestamp = t.alarm_timestamp AND d.alarm_code = t.alarm_code
		  AND t.cleared_at IS NOT NULL AND d.cleared_at IS NULL;
	`); err != nil {
		return err
	}

	if err := tx.Commit(ctx); err != nil {
		return err
	}

	aid := strings.TrimSpace(p.AssetID)
	if aid != "" && s.scadaPool != nil && s.isKnownScadaAsset(ctx, aid) {
		type scadaAlarmKey struct {
			batchNo   string
			alarmCode string
			occurred  int64
		}
		type scadaAlarmRow struct {
			batchNo   string
			sev       string
			state     string
			alarmCode string
			title     string
			detail    string
			occurred  time.Time
			clearedAt *time.Time
		}
		dedupScada := make(map[scadaAlarmKey]scadaAlarmRow, len(validAlarms))
		for _, a := range validAlarms {
			bno, _ := s.resolveTelemetryBatch(ctx, a.MachineNo, aid, "", a.BatchRefNo)
			if bno == "" {
				bno = cleanBatchIdentifier(a.BatchRefNo)
			}
			sev := strings.ToUpper(strings.TrimSpace(a.Severity))
			if sev == "" {
				sev = "WARNING"
			}
			state := "ACTIVE"
			clearedAt := a.ClearedAt
			if clearedAt != nil {
				state = "CLEARED"
			} else if time.Since(a.AlarmTimestamp) > 15*time.Minute {
				// Historical ALARMS.LOG entries do not carry cleared_at; do not leave old entries permanently ACTIVE.
				state = "CLEARED"
				ct := a.AlarmTimestamp
				clearedAt = &ct
			}
			k := scadaAlarmKey{batchNo: bno, alarmCode: a.AlarmCode, occurred: a.AlarmTimestamp.UnixNano()}
			dedupScada[k] = scadaAlarmRow{
				batchNo:   bno,
				sev:       sev,
				state:     state,
				alarmCode: a.AlarmCode,
				title:     fmt.Sprintf("Alarm #%s", a.AlarmCode),
				detail:    a.AlarmText,
				occurred:  a.AlarmTimestamp,
				clearedAt: clearedAt,
			}
		}

		scadaRows := make([][]interface{}, 0, len(dedupScada))
		for _, r := range dedupScada {
			var bnoPtr *string
			if r.batchNo != "" {
				b := r.batchNo
				bnoPtr = &b
			}
			scadaRows = append(scadaRows, []interface{}{
				aid, bnoPtr, r.sev, r.state, r.alarmCode, r.title, r.detail, r.occurred, r.clearedAt, r.occurred,
			})
		}

		if len(scadaRows) > 0 {
			if txScada, err := s.scadaPool.Begin(ctx); err == nil {
				defer func() { _ = txScada.Rollback(ctx) }()
				if _, err := txScada.Exec(ctx, `
					CREATE TEMP TABLE tmp_alarm_event ON COMMIT DROP AS
					SELECT asset_id, batch_no, severity, event_state, alarm_code, title, detail, occurred_at, cleared_at, source_ts
					FROM alarm_event LIMIT 0;
				`); err == nil {
					if _, err := txScada.CopyFrom(
						ctx,
						pgx.Identifier{"tmp_alarm_event"},
						[]string{"asset_id", "batch_no", "severity", "event_state", "alarm_code", "title", "detail", "occurred_at", "cleared_at", "source_ts"},
						pgx.CopyFromRows(scadaRows),
					); err == nil {
						if _, err := txScada.Exec(ctx, `
							INSERT INTO alarm_event (
								alarm_event_id, asset_id, batch_no, severity, event_state,
								alarm_code, title, detail, occurred_at, cleared_at, source_ts,
								created_at, event_class, alarm_source
							)
							SELECT gen_random_uuid(), asset_id, batch_no, severity, event_state,
							       alarm_code, title, detail, occurred_at, cleared_at, source_ts,
							       NOW(), 'BATCH_ALARM', 'SETEX_ALARMS_LOG'
							FROM tmp_alarm_event
							ON CONFLICT (asset_id, batch_no, alarm_code, occurred_at) WHERE (event_class = 'BATCH_ALARM')
							DO UPDATE SET
								cleared_at = COALESCE(alarm_event.cleared_at, EXCLUDED.cleared_at),
								event_state = CASE WHEN COALESCE(alarm_event.cleared_at, EXCLUDED.cleared_at) IS NOT NULL THEN 'CLEARED' ELSE alarm_event.event_state END;
						`); err == nil {
							_ = txScada.Commit(ctx)
						}
					}
				}
			}
		}
	}

	return nil
}

// IngestHmiEvents persists parsed SETEX EVENTS.LOG entries into existing pt_smm_scada tables
// (machine_activity_event for INTERVENT / OPERATOR_CALL, alarm_event for ALARM) without creating new tables.
func (s *Storage) IngestHmiEvents(ctx context.Context, p HmiEventsPayload) error {
	if len(p.Events) == 0 || s.scadaPool == nil {
		return nil
	}
	aid := strings.TrimSpace(p.AssetID)
	if aid == "" || !s.isKnownScadaAsset(ctx, aid) {
		return nil
	}

	loc, err := time.LoadLocation("Asia/Jakarta")
	if err != nil {
		loc = time.FixedZone("WIB", 7*3600)
	}

	parseTS := func(raw string) (time.Time, bool) {
		sVal := strings.TrimSpace(raw)
		if sVal == "" {
			return time.Time{}, false
		}
		if t, e := time.Parse(time.RFC3339, sVal); e == nil {
			return t, true
		}
		if t, e := time.ParseInLocation("2006-01-02 15:04:05", sVal, loc); e == nil {
			return t, true
		}
		return time.Time{}, false
	}

	// Process oldest-to-newest so started/activated precede finished/cleared
	ordered := make([]HmiEventItem, len(p.Events))
	copy(ordered, p.Events)
	sort.SliceStable(ordered, func(i, j int) bool {
		if ordered[i].Timestamp == ordered[j].Timestamp {
			return ordered[i].SeqNo < ordered[j].SeqNo
		}
		return ordered[i].Timestamp < ordered[j].Timestamp
	})

	scadaBatch := &pgx.Batch{}
	for _, ev := range ordered {
		ts, ok := parseTS(ev.Timestamp)
		if !ok {
			continue
		}
		bno := strings.TrimSpace(ev.BatchNo)
		if bno == "" {
			bno = strings.TrimSpace(p.BatchNo)
		}
		metaBytes, _ := json.Marshal(map[string]interface{}{
			"seq_no": ev.SeqNo,
			"plc_id": ev.PlcID,
			"code":   ev.Code,
			"state":  ev.State,
		})

		if ev.Category == "ALARM" {
			if ev.Code == 0 || ev.Code == 65535 || !isValidAlarmTS(ts) {
				continue
			}
			alarmCode := strconv.Itoa(ev.Code)
			switch ev.State {
			case "activated":
				scadaBatch.Queue(`
					INSERT INTO alarm_event (
						alarm_event_id, asset_id, batch_no, severity, event_state,
						alarm_code, title, detail, occurred_at, source_ts,
						created_at, event_class, alarm_source
					)
					VALUES (
						gen_random_uuid(), $1, NULLIF($2, ''), 'WARNING', 'ACTIVE',
						$3, $4, $5, $6, $6,
						NOW(), 'BATCH_ALARM', 'SETEX_EVENTS_LOG'
					)
					ON CONFLICT (asset_id, batch_no, alarm_code, occurred_at) WHERE (event_class = 'BATCH_ALARM')
					DO NOTHING;
				`, aid, bno, alarmCode, fmt.Sprintf("Alarm Code #%d", ev.Code), ev.Description, ts)
			case "acknowledged":
				scadaBatch.Queue(`
					UPDATE alarm_event
					SET acknowledged_at = COALESCE(acknowledged_at, $3)
					WHERE asset_id = $1 AND alarm_code = $2
					  AND occurred_at <= $3 AND cleared_at IS NULL;
				`, aid, alarmCode, ts)
			case "finished":
				scadaBatch.Queue(`
					UPDATE alarm_event
					SET cleared_at = COALESCE(cleared_at, $3),
					    event_state = 'CLEARED'
					WHERE asset_id = $1 AND alarm_code = $2
					  AND occurred_at <= $3 AND cleared_at IS NULL;
				`, aid, alarmCode, ts)
			}
			continue
		}

		// Non-alarm HMI events: INTERVENT / OPERATOR_CALL -> machine_activity_event
		// DB check constraint allows: MAINTENANCE, DOWNTIME, STOP, PRODUCTION
		cat := "PRODUCTION"
		title := "Intervent"
		if ev.Category == "OPERATOR_CALL" {
			cat = "STOP"
			title = fmt.Sprintf("Operator Call Function %d", ev.Code)
		}

		switch ev.State {
		case "started":
			scadaBatch.Queue(`
				INSERT INTO machine_activity_event (
					event_id, asset_id, process_type, category, event_title,
					reason_text, batch_no, start_time, status, source_channel, metadata
				)
				SELECT gen_random_uuid(), $1, 'JETFLOW', $2, $3,
				       $4, NULLIF($5, ''), $6, 'IN_PROGRESS', 'SETEX_EVENTS_LOG', $7::jsonb
				WHERE NOT EXISTS (
					SELECT 1 FROM machine_activity_event
					WHERE asset_id = $1 AND category = $2 AND event_title = $3
					  AND start_time = $6 AND source_channel = 'SETEX_EVENTS_LOG'
				);
			`, aid, cat, title, ev.Description, bno, ts, string(metaBytes))
		case "finished":
			scadaBatch.Queue(`
				WITH updated AS (
					UPDATE machine_activity_event
					SET end_time = COALESCE(end_time, $4),
					    duration_seconds = COALESCE(duration_seconds, GREATEST(0, EXTRACT(EPOCH FROM ($4 - start_time))::int)),
					    status = 'RESOLVED',
					    updated_at = NOW()
					WHERE event_id = (
						SELECT event_id FROM machine_activity_event
						WHERE asset_id = $1 AND category = $2 AND event_title = $3
						  AND source_channel = 'SETEX_EVENTS_LOG'
						  AND status = 'IN_PROGRESS' AND start_time <= $4
						ORDER BY start_time DESC
						LIMIT 1
					)
					RETURNING event_id
				)
				INSERT INTO machine_activity_event (
					event_id, asset_id, process_type, category, event_title,
					reason_text, batch_no, start_time, end_time, duration_seconds,
					status, source_channel, metadata
				)
				SELECT gen_random_uuid(), $1, 'JETFLOW', $2, $3,
				       $5, NULLIF($6, ''), $4, $4, 0,
				       'RESOLVED', 'SETEX_EVENTS_LOG', $7::jsonb
				WHERE NOT EXISTS (SELECT 1 FROM updated)
				  AND NOT EXISTS (
					SELECT 1 FROM machine_activity_event
					WHERE asset_id = $1 AND category = $2 AND event_title = $3
					  AND start_time <= $4 AND end_time = $4 AND source_channel = 'SETEX_EVENTS_LOG'
				);
			`, aid, cat, title, ts, ev.Description, bno, string(metaBytes))
		default:
			scadaBatch.Queue(`
				INSERT INTO machine_activity_event (
					event_id, asset_id, process_type, category, event_title,
					reason_text, batch_no, start_time, end_time, duration_seconds,
					status, source_channel, metadata
				)
				SELECT gen_random_uuid(), $1, 'JETFLOW', $2, $3,
				       $4, NULLIF($5, ''), $6, $6, 0,
				       'RESOLVED', 'SETEX_EVENTS_LOG', $7::jsonb
				WHERE NOT EXISTS (
					SELECT 1 FROM machine_activity_event
					WHERE asset_id = $1 AND category = $2 AND event_title = $3
					  AND start_time = $6 AND reason_text = $4 AND source_channel = 'SETEX_EVENTS_LOG'
				);
			`, aid, cat, title, ev.Description, bno, ts, string(metaBytes))
		}
	}

	if scadaBatch.Len() == 0 {
		return nil
	}
	br := s.scadaPool.SendBatch(ctx, scadaBatch)
	return br.Close()
}

func (s *Storage) Close() {
	if s.jetflowPool != nil {
		s.jetflowPool.Close()
	}
	if s.scadaPool != nil {
		s.scadaPool.Close()
	}
}
