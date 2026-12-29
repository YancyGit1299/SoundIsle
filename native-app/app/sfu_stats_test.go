package main

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"testing"
	"time"

	"github.com/pion/interceptor"
	"github.com/pion/rtcp"
	"github.com/pion/webrtc/v4"
)

func TestViewerFeedbackNackCounts(t *testing.T) {
	var feedback viewerFeedback
	feedback.addNack(&rtcp.TransportLayerNack{Nacks: []rtcp.NackPair{
		{PacketID: 100, LostPackets: 0b101},
		{PacketID: 110},
	}})
	got := feedback.snapshot()
	if got.nackPackets != 1 || got.nackRequests != 4 {
		t.Fatalf("nack stats = packets %d requests %d, want 1 and 4", got.nackPackets, got.nackRequests)
	}
}

func TestViewerFeedbackReportsAndRequests(t *testing.T) {
	var feedback viewerFeedback
	feedback.addPLI()
	feedback.addFIR()
	at := time.Unix(1700000000, 0)
	feedback.addReport(rtcp.ReceptionReport{FractionLost: 64, TotalLost: 12, Jitter: 900}, at)
	got := feedback.snapshot()
	if got.pliRequests != 1 || got.firRequests != 1 {
		t.Fatalf("request stats = pli %d fir %d", got.pliRequests, got.firRequests)
	}
	if got.rrReports != 1 || got.fractionLost != 0.25 || got.totalLost != 12 || got.jitterRaw != 900 {
		t.Fatalf("report stats = %+v", got)
	}
	if !got.lastReportAt.Equal(at) {
		t.Fatalf("lastReportAt = %v, want %v", got.lastReportAt, at)
	}
}

func TestRTCPCounterCountsOutgoingNack(t *testing.T) {
	const ssrc = uint32(0x12345678)
	before := outgoingNackCount(ssrc)
	writes := 0
	raw := interceptor.RTCPWriterFunc(func(packets []rtcp.Packet, _ interceptor.Attributes) (int, error) {
		writes += len(packets)
		return len(packets), nil
	})
	writer := (&rtcpCounterInterceptor{}).BindRTCPWriter(raw)
	if _, err := writer.Write([]rtcp.Packet{&rtcp.TransportLayerNack{MediaSSRC: ssrc}}, nil); err != nil {
		t.Fatal(err)
	}
	if writes != 1 {
		t.Fatalf("forwarded writes = %d, want 1", writes)
	}
	if got := outgoingNackCount(ssrc); got != before+1 {
		t.Fatalf("outgoing nacks = %d, want %d", got, before+1)
	}
}

func TestPickCandidateRTT(t *testing.T) {
	report := webrtc.StatsReport{
		"pair-1": webrtc.ICECandidatePairStats{
			State:                webrtc.StatsICECandidatePairStateSucceeded,
			Nominated:            false,
			CurrentRoundTripTime: 0.020,
		},
		"pair-2": webrtc.ICECandidatePairStats{
			State:                webrtc.StatsICECandidatePairStateSucceeded,
			Nominated:            true,
			CurrentRoundTripTime: 0.040,
		},
	}
	rtt := pickCandidateRTT(report)
	if rtt == nil || *rtt != 40 {
		t.Fatalf("rtt = %v, want 40ms", rtt)
	}
	if pickCandidateRTT(webrtc.StatsReport{}) != nil {
		t.Fatal("empty stats must not report RTT")
	}
}

func TestBuildSFUStatsSnapshotEmpty(t *testing.T) {
	snapshot := buildSFUStatsSnapshot()
	if snapshot.Timestamp == "" || snapshot.Users == nil || snapshot.Sources == nil {
		t.Fatalf("invalid snapshot shape: %+v", snapshot)
	}
	data, err := json.Marshal(snapshot)
	if err != nil {
		t.Fatal(err)
	}
	var decoded map[string]any
	if err := json.Unmarshal(data, &decoded); err != nil {
		t.Fatal(err)
	}
	if _, ok := decoded["users"]; !ok {
		t.Fatal("snapshot missing users")
	}
	if _, ok := decoded["sources"]; !ok {
		t.Fatal("snapshot missing sources")
	}
}

func TestSFUStatsHandlerMethods(t *testing.T) {
	req := httptest.NewRequest(http.MethodGet, "/stats", nil)
	rec := httptest.NewRecorder()
	writeSFUStats(rec, req)
	if rec.Code != http.StatusOK {
		t.Fatalf("GET status = %d", rec.Code)
	}
	if rec.Header().Get("Cache-Control") != "no-store" {
		t.Fatalf("Cache-Control = %q", rec.Header().Get("Cache-Control"))
	}
	if !json.Valid(rec.Body.Bytes()) {
		t.Fatal("GET body is not valid JSON")
	}

	req = httptest.NewRequest(http.MethodPost, "/stats", nil)
	rec = httptest.NewRecorder()
	writeSFUStats(rec, req)
	if rec.Code != http.StatusMethodNotAllowed {
		t.Fatalf("POST status = %d, want 405", rec.Code)
	}
}

func TestStartSFUStatsRejectsNonLoopback(t *testing.T) {
	if err := startSFUStats("0.0.0.0:0"); err == nil {
		t.Fatal("non-loopback stats listener must be rejected")
	}
	if err := startSFUStats("127.0.0.1:bad"); err == nil {
		t.Fatal("invalid stats address must be rejected")
	}
}
