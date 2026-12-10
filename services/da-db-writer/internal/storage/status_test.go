package storage

import "testing"

func TestResolveStatusPair(t *testing.T) {
	tests := []struct {
		name      string
		payload   StatusPayload
		wantMach  string
		wantScada string
	}{
		{
			name: "ftp unreachable when not program end",
			payload: StatusPayload{
				ConnectionStatus:      "OFFLINE",
				MachineState:          "FTP_UNREACHABLE",
				BatchNo:               "PKP809",
				BatchCompletionStatus: "INCOMPLETE",
			},
			wantMach:  "FTP_UNREACHABLE",
			wantScada: "ftp_unreachable",
		},
		{
			name: "ftp unreachable at program end becomes idle",
			payload: StatusPayload{
				ConnectionStatus:      "OFFLINE",
				MachineState:          "IDLE",
				BatchNo:               "PKP809",
				IsProgramEnd:          1,
				BatchCompletionStatus: "COMPLETED",
			},
			wantMach:  "IDLE",
			wantScada: "idle",
		},
		{
			name: "no batch active becomes idle",
			payload: StatusPayload{
				ConnectionStatus: "ONLINE",
				MachineState:     "IDLE",
				BatchNo:          "",
			},
			wantMach:  "IDLE",
			wantScada: "idle",
		},
		{
			name: "online without batch and no explicit state becomes idle",
			payload: StatusPayload{
				ConnectionStatus: "ONLINE",
				BatchNo:          "",
			},
			wantMach:  "IDLE",
			wantScada: "idle",
		},
		{
			name: "online with placeholder batch 000000 and not running becomes idle",
			payload: StatusPayload{
				ConnectionStatus: "ONLINE",
				BatchNo:          "000000",
			},
			wantMach:  "IDLE",
			wantScada: "idle",
		},
		{
			name: "running with active batch",
			payload: StatusPayload{
				ConnectionStatus: "ONLINE",
				MachineState:     "RUNNING",
				BatchNo:          "PLA245",
				IsRunning:        1,
			},
			wantMach:  "RUNNING",
			wantScada: "running",
		},
		{
			name: "paused with active batch",
			payload: StatusPayload{
				ConnectionStatus: "ONLINE",
				MachineState:     "PAUSED",
				BatchNo:          "PLA245",
				IsPaused:         1,
			},
			wantMach:  "PAUSED",
			wantScada: "paused",
		},
	}

	for _, tc := range tests {
		t.Run(tc.name, func(t *testing.T) {
			gotMach, gotScada := resolveStatusPair(tc.payload)
			if gotMach != tc.wantMach || gotScada != tc.wantScada {
				t.Fatalf("resolveStatusPair() = (%q, %q), want (%q, %q)", gotMach, gotScada, tc.wantMach, tc.wantScada)
			}
		})
	}
}
