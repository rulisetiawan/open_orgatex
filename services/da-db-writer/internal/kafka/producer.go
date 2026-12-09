package kafka

import (
	"context"
	"encoding/json"
	"log/slog"
	"time"

	kafkago "github.com/segmentio/kafka-go"
)

type TagBatchEvent struct {
	EventType string    `json:"event_type"`
	Source    string    `json:"source"`
	AssetIDs  []string  `json:"asset_ids"`
	TagCount  int       `json:"tag_count"`
	BatchSize int       `json:"batch_size"`
	Timestamp time.Time `json:"timestamp"`
}

type Producer struct {
	writer *kafkago.Writer
	logger *slog.Logger
}

// NewProducer creates a non-blocking async Kafka writer for batch change notifications.
func NewProducer(brokers []string, topic string, logger *slog.Logger) *Producer {
	if len(brokers) == 0 || topic == "" {
		return nil
	}

	w := &kafkago.Writer{
		Addr:         kafkago.TCP(brokers...),
		Topic:        topic,
		Balancer:     &kafkago.LeastBytes{},
		BatchTimeout: 50 * time.Millisecond,
		WriteTimeout: 3 * time.Second,
		RequiredAcks: kafkago.RequireOne,
		Async:        true,
		Completion: func(messages []kafkago.Message, err error) {
			if err != nil && logger != nil {
				logger.Debug("Kafka async write error", "topic", topic, "count", len(messages), "error", err)
			}
		},
	}

	if logger != nil {
		logger.Info("Kafka batch notifier initialized", "brokers", brokers, "topic", topic)
	}

	return &Producer{
		writer: w,
		logger: logger,
	}
}

// PublishTagBatch emits a single notification event after a telemetry batch commits.
func (p *Producer) PublishTagBatch(ctx context.Context, assetIDs []string, tagCount int, batchSize int) {
	if p == nil || p.writer == nil || len(assetIDs) == 0 {
		return
	}

	evt := TagBatchEvent{
		EventType: "tag_latest_changed",
		Source:    "da-db-writer",
		AssetIDs:  assetIDs,
		TagCount:  tagCount,
		BatchSize: batchSize,
		Timestamp: time.Now().UTC(),
	}

	payload, err := json.Marshal(evt)
	if err != nil {
		return
	}

	pubCtx, cancel := context.WithTimeout(ctx, 2*time.Second)
	defer cancel()

	key := "batch"
	if len(assetIDs) == 1 {
		key = assetIDs[0]
	}

	if err := p.writer.WriteMessages(pubCtx, kafkago.Message{
		Key:   []byte(key),
		Value: payload,
	}); err != nil && p.logger != nil {
		p.logger.Debug("Kafka publish skipped", "error", err)
	}
}

func (p *Producer) Close() error {
	if p == nil || p.writer == nil {
		return nil
	}
	return p.writer.Close()
}
