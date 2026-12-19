package mqtt

import "testing"

func TestEventShardIndexDeterministicAndBounded(t *testing.T) {
	const shards = 4
	idx1 := eventShardIndex("JF-LB-10", shards)
	idx2 := eventShardIndex("jf-lb-10", shards)
	if idx1 != idx2 {
		t.Fatalf("expected case-insensitive deterministic shard, got %d vs %d", idx1, idx2)
	}
	if idx1 < 0 || idx1 >= shards {
		t.Fatalf("shard index out of bounds: %d", idx1)
	}
	if eventShardIndex("JF-LB-10", 1) != 0 {
		t.Fatalf("expected 0 when numShards == 1")
	}
}
