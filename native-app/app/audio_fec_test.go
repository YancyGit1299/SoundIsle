//go:build windows && soundnative

package main

import (
	"bytes"
	"errors"
	"math"
	"os"
	"path/filepath"
	"slices"
	"testing"
	"time"
	"unsafe"
)

// The tests in this file drive the bundled libopus.dll and the exact production
// decode/encode helpers (decodeJitterFrame, unpackFEC, encodeVoice,
// encodeSystemSound, sendVoicePacket). No audio device or window is touched.

func fecTestSetup(t *testing.T) {
	t.Helper()
	rt, err := filepath.Abs(filepath.Join("..", "native", "runtime"))
	if err != nil {
		t.Fatal(err)
	}
	if _, err := os.Stat(filepath.Join(rt, "libopus.dll")); err != nil {
		t.Skip("libopus.dll not present in native/runtime")
	}
	oldHome := homeDir
	homeDir = rt
	t.Cleanup(func() { homeDir = oldHome })
	if !audioLibrary() {
		t.Skip("libopus.dll could not be loaded")
	}
}

func fecTestCtlGet(t *testing.T, enc uintptr, request int, name string) int32 {
	t.Helper()
	var value int32
	code, _, _ := oCtl.Call(enc, uintptr(request), uintptr(unsafe.Pointer(&value)))
	if int32(code) != 0 {
		t.Fatalf("opus_encoder_ctl(%s=%d) returned %d", name, request, int32(code))
	}
	return value
}

// TestOpusEncoderFECLossDTXConfiguration checks the actual encoder state through
// libopus CTL GET requests (not just constants in source). Voice keeps FEC=1,
// asks for 10% loss and enables DTX; system sound keeps FEC=1, 6% loss and DTX=0.
func TestOpusEncoderFECLossDTXConfiguration(t *testing.T) {
	fecTestSetup(t)
	for _, tc := range []struct {
		name    string
		create  func() uintptr
		bitrate int32
		fec     int32
		loss    int32
		dtx     int32
	}{
		{"encodeVoice", encodeVoice, 32000, 1, 10, 1},
		{"encodeSystemSound", encodeSystemSound, 96000, 1, 6, 0},
	} {
		t.Run(tc.name, func(t *testing.T) {
			enc := tc.create()
			if enc == 0 {
				t.Fatalf("%s returned 0", tc.name)
			}
			defer oFree.Call(enc)
			if got := fecTestCtlGet(t, enc, opusGetBitrateRequest, "GET_BITRATE"); got != tc.bitrate {
				t.Errorf("GET_BITRATE = %d, want %d", got, tc.bitrate)
			}
			if got := fecTestCtlGet(t, enc, opusGetInbandFECRequest, "GET_INBAND_FEC"); got != tc.fec {
				t.Errorf("GET_INBAND_FEC = %d, want %d", got, tc.fec)
			}
			if got := fecTestCtlGet(t, enc, opusGetPacketLossPercRequest, "GET_PACKET_LOSS_PERC"); got != tc.loss {
				t.Errorf("GET_PACKET_LOSS_PERC = %d, want %d", got, tc.loss)
			}
			if got := fecTestCtlGet(t, enc, opusGetDTXRequest, "GET_DTX"); got != tc.dtx {
				t.Errorf("GET_DTX = %d, want %d", got, tc.dtx)
			}
		})
	}
}

// TestOpusSystemSoundSilenceIsNotDTXSuppressed checks the runtime counterpart
// of GET_DTX=0: silent 20 ms frames from the system-sound encoder must stay
// full-size instead of collapsing to DTX TOC packets like voice does.
func TestOpusSystemSoundSilenceIsNotDTXSuppressed(t *testing.T) {
	fecTestSetup(t)
	enc := encodeSystemSound()
	if enc == 0 {
		t.Fatal("encodeSystemSound returned 0")
	}
	defer oFree.Call(enc)
	silence := make([]int16, 960)
	var buf [1500]byte
	for i := 0; i < 10; i++ {
		data := encodePCM(enc, silence, buf[:])
		if len(data) < 40 {
			t.Fatalf("system sound silence frame %d = %d bytes; DTX appears to be active, but only voice may enable it", i, len(data))
		}
	}
}

// TestSendVoicePacketHandlesEmptyAndDTXPayloads pins the production Pion guard:
// an empty encode never reaches Pion, while libopus 1.6.1's 1-byte TOC-only DTX
// packet must be sent so RTP sequence numbers and timestamps stay continuous.
func TestSendVoicePacketHandlesEmptyAndDTXPayloads(t *testing.T) {
	var written [][]byte
	write := func(b []byte) error {
		written = append(written, append([]byte(nil), b...))
		return nil
	}
	if sendVoicePacket(nil, write) {
		t.Fatal("nil payload was handed to Pion")
	}
	if sendVoicePacket([]byte{}, write) {
		t.Fatal("empty payload was handed to Pion")
	}
	if sendVoicePacket([]byte{0x78}, nil) {
		t.Fatal("nil writer reported success")
	}
	if len(written) != 0 {
		t.Fatalf("empty payloads reached Pion: %v", written)
	}
	if !sendVoicePacket([]byte{0x78}, write) {
		t.Fatal("1-byte DTX TOC payload was dropped")
	}
	if len(written) != 1 || !bytes.Equal(written[0], []byte{0x78}) {
		t.Fatalf("written payloads = %v, want exactly one 1-byte 0x78 TOC", written)
	}
	called := false
	if sendVoicePacket([]byte{0x78}, func([]byte) error { called = true; return errors.New("closed") }) {
		t.Fatal("write error reported success")
	}
	if !called {
		t.Fatal("non-empty payload was not passed to the writer")
	}
}

// TestOpusVoiceDTXSilenceToSpeechThroughJitter covers the DTX timing risk end
// to end: active speech -> 1.6 s of silence (DTX) -> active speech. The real
// encodeVoice output is run through sendVoicePacket (the production Pion
// guard), then carried as RTP-like packets into the adaptive jitter buffer and
// decoded through decodeJitterFrame. Bundled libopus 1.6.1 emits a 1-byte
// TOC-only packet every 20 ms during deep silence, so sequence numbers and RTP
// timestamps stay continuous; the receiver must play every frame with no PLC
// burst, no duplicate/lost frame, and no timing shift.
func TestOpusVoiceDTXSilenceToSpeechThroughJitter(t *testing.T) {
	fecTestSetup(t)
	const (
		speechFrames  = 10
		silenceFrames = 80
	)
	pcm := fecTestSpeechSignal(40)
	enc := encodeVoice()
	if enc == 0 {
		t.Fatal("encodeVoice returned 0")
	}
	var packet [1500]byte
	speech1 := make([][]byte, 0, speechFrames)
	silence := make([][]byte, 0, silenceFrames)
	speech2 := make([][]byte, 0, speechFrames)
	for i := 6; i < 6+speechFrames; i++ {
		data := encodePCM(enc, pcm[i*960:(i+1)*960], packet[:])
		if len(data) == 0 {
			t.Fatalf("speech frame %d encoded to an empty payload", i)
		}
		speech1 = append(speech1, append([]byte(nil), data...))
	}
	silent := make([]int16, 960)
	for i := 0; i < silenceFrames; i++ {
		data := encodePCM(enc, silent, packet[:])
		silence = append(silence, append([]byte(nil), data...))
	}
	for i := 22; i < 22+speechFrames; i++ {
		data := encodePCM(enc, pcm[i*960:(i+1)*960], packet[:])
		if len(data) == 0 {
			t.Fatalf("resumed speech frame %d encoded to an empty payload", i)
		}
		speech2 = append(speech2, append([]byte(nil), data...))
	}
	oFree.Call(enc)

	// DTX size evidence: active frames stay full-size while silence shrinks to
	// 1-byte TOC packets (plus the encoder's initial hangover and periodic
	// comfort-noise refreshes).
	activeBytes, activeCount := 0, 0
	for _, p := range append(append([][]byte{}, speech1...), speech2...) {
		if len(p) < 30 {
			t.Fatalf("active speech frame is only %d bytes, want >= 30", len(p))
		}
		activeBytes += len(p)
		activeCount++
	}
	activeAvg := float64(activeBytes) / float64(activeCount)
	tiny, silenceBytes, empty := 0, 0, 0
	for _, p := range silence {
		silenceBytes += len(p)
		switch len(p) {
		case 0:
			empty++
		case 1:
			tiny++
		}
	}
	silenceAvg := float64(silenceBytes) / float64(silenceFrames)
	if empty != 0 {
		t.Fatalf("bundled libopus returned %d empty DTX payloads, expected 1-byte TOC packets; RTP sequence/timestamp continuity for this DTX mode must be revalidated", empty)
	}
	if tiny < 60 {
		t.Fatalf("silence had only %d/%d 1-byte TOC payloads (avg %.2f bytes); DTX does not look active", tiny, silenceFrames, silenceAvg)
	}
	if silenceAvg >= activeAvg*0.25 {
		t.Fatalf("DTX silence averages %.2f bytes/frame vs active speech %.2f bytes/frame; want silence < 25%%", silenceAvg, activeAvg)
	}
	t.Logf("DTX payloads: active avg=%.1f bytes over %d frames, silence avg=%.2f bytes over %d frames (1-byte TOC=%d, hangover/refresh frames=%d)", activeAvg, activeCount, silenceAvg, silenceFrames, tiny, silenceFrames-tiny)

	// Model Pion's TrackLocalStaticSample: every non-empty sample written gets
	// one RTP packet and advances both sequence number and timestamp (20 ms).
	// Empty payloads never reach Pion (sendVoicePacket), so neither advances.
	type sentPacket struct {
		seq     uint16
		ts      uint32
		payload []byte
		at      time.Duration
	}
	all := make([][]byte, 0, len(speech1)+len(silence)+len(speech2))
	all = append(all, speech1...)
	all = append(all, silence...)
	all = append(all, speech2...)
	var sent []sentPacket
	seq := uint16(1000)
	var ts uint32
	skippedEmpty := 0
	for i, payload := range all {
		at := time.Duration(i*20) * time.Millisecond
		wrote := sendVoicePacket(payload, func(b []byte) error {
			sent = append(sent, sentPacket{seq: seq, ts: ts, payload: append([]byte(nil), b...), at: at})
			return nil
		})
		if wrote {
			seq++
			ts += 960
		} else {
			skippedEmpty++
		}
	}
	if skippedEmpty != 0 || len(sent) != len(all) {
		t.Fatalf("sent %d payloads (skipped empty=%d), want all %d", len(sent), skippedEmpty, len(all))
	}
	for i, p := range sent {
		if p.seq != uint16(1000+i) {
			t.Fatalf("RTP seq[%d] = %d, want %d (DTX must not create a sequence jump)", i, p.seq, 1000+i)
		}
		if p.ts != uint32(i*960) {
			t.Fatalf("RTP timestamp[%d] = %d, want %d (DTX must not create a timestamp jump)", i, p.ts, i*960)
		}
		if !bytes.Equal(p.payload, all[i]) {
			t.Fatalf("sent payload %d changed", i)
		}
	}

	// Playout through the production adaptive jitter + decode path.
	base := time.Unix(43000, 0)
	j := newAdaptiveAudioJitter()
	j.enableFEC()
	dec := newDecoder()
	if dec == 0 {
		t.Fatal("newDecoder returned 0")
	}
	defer oDecodeFree.Call(dec)
	type outcome struct {
		action audioJitterAction
		seq    uint16
		at     time.Duration
		pcm    []int16
	}
	var outcomes []outcome
	var pcmBuf [5760]int16
	next := 0
	for t := time.Duration(0); t <= 4*time.Second && len(outcomes) < len(sent); t += audioJitterTick {
		for next < len(sent) && sent[next].at <= t {
			j.push(sent[next].seq, sent[next].payload, base.Add(sent[next].at))
			next++
		}
		d := j.next(base.Add(t))
		if d.action != audioJitterPlay && d.action != audioJitterFEC && d.action != audioJitterPLC {
			continue
		}
		out := decodeJitterFrame(j, dec, d, pcmBuf[:])
		outcomes = append(outcomes, outcome{action: d.action, seq: d.seq, at: t, pcm: append([]int16(nil), out...)})
	}
	if len(outcomes) != len(sent) {
		t.Fatalf("played %d frames, want %d (DTX gap must not drop frames or stop playout)", len(outcomes), len(sent))
	}
	for i, o := range outcomes {
		if o.action != audioJitterPlay {
			t.Fatalf("outcome %d action = %v, want Play (DTX 1-byte packets must decode as normal frames, no PLC/FEC)", i, o.action)
		}
		if o.seq != sent[i].seq {
			t.Fatalf("outcome %d seq = %d, want %d: DTX stream reordered/duplicated/dropped", i, o.seq, sent[i].seq)
		}
		if want := time.Duration(60+20*i) * time.Millisecond; o.at != want {
			t.Fatalf("outcome %d played at %v, want %v: DTX gap distorted the playout clock", i, o.at, want)
		}
		if lag := o.at - sent[i].at; lag != 60*time.Millisecond {
			t.Fatalf("outcome %d played %v after arrival, want 60 ms (no early/catch-up playback)", i, lag)
		}
		if len(o.pcm) != 960 {
			t.Fatalf("outcome %d decoded %d samples, want 960", i, len(o.pcm))
		}
	}

	// Decoded energy confirms that DTX frames decode to comfort/silence (not a
	// PLC burst or garbage) and that speech resumes cleanly after 1.6 s.
	meanRMS := func(from, to int) float64 {
		var sum float64
		for i := from; i < to; i++ {
			sum += fecTestRMS(outcomes[i].pcm)
		}
		return sum / float64(to-from)
	}
	maxRMS := func(from, to int) float64 {
		m := 0.0
		for i := from; i < to; i++ {
			if r := fecTestRMS(outcomes[i].pcm); r > m {
				m = r
			}
		}
		return m
	}
	speech1RMS := meanRMS(0, speechFrames)
	silenceRMS := meanRMS(speechFrames, speechFrames+silenceFrames)
	speech2RMS := meanRMS(speechFrames+silenceFrames, len(outcomes))
	if speech1RMS < 1000 {
		t.Fatalf("initial speech RMS = %.1f, want > 1000", speech1RMS)
	}
	if silenceRMS >= 20 || maxRMS(speechFrames+10, len(outcomes)-speechFrames) >= 20 {
		t.Fatalf("DTX silence decoded too loud: mean RMS=%.2f, max deep-silence RMS=%.2f (abnormal comfort noise/PLC?)", silenceRMS, maxRMS(speechFrames+10, len(outcomes)-speechFrames))
	}
	if speech2RMS < 500 {
		t.Fatalf("resumed speech RMS after DTX = %.1f, want > 500", speech2RMS)
	}
	t.Logf("DTX decode RMS: speech1=%.1f, silence mean=%.2f (max=%.2f), resumed speech2=%.1f; RTP seq/ts contiguous across all %d packets", speech1RMS, silenceRMS, maxRMS(speechFrames, speechFrames+silenceFrames), speech2RMS, len(sent))

	s := j.snapshot()
	if s.PLCFrames != 0 || s.FECAttempts != 0 || s.FECFrames != 0 || s.FECFallbacks != 0 {
		t.Fatalf("DTX stream triggered concealment/FEC: %+v", s)
	}
	if s.Accepted != uint64(len(sent)) || s.Reordered != 0 || s.Late != 0 || s.Duplicates != 0 || s.Resyncs != 0 {
		t.Fatalf("DTX stream disturbed jitter packet accounting: %+v", s)
	}
	if s.DelayUps != 0 || s.DelayDowns != 0 || s.TargetDelayMs != 60 || s.CurrentDelayMs != 60 {
		t.Fatalf("DTX stream changed adaptive delay: %+v", s)
	}
	if next != len(sent) {
		t.Fatalf("only %d/%d packets were pushed before playout ended", next, len(sent))
	}
}

// fecTestSpeechSignal synthesises a deterministic voiced, syllabic speech-like
// signal: a 120 Hz vibrato fundamental with 24 harmonics shaped by formant
// resonances, a 0.42 s syllable envelope (0.33 s voiced, 0.09 s pause) and a
// small deterministic noise floor. A pure sine or unmodulated tone is not
// classified as speech by libopus and does not make it emit LBRR reliably.
func fecTestSpeechSignal(frames int) []int16 {
	const (
		sampleRate = 48000
		frameSize  = 960
	)
	n := frames * frameSize
	raw := make([]float64, n)
	phase := 0.0
	maxAbs := 0.0
	for i := 0; i < n; i++ {
		t := float64(i) / sampleRate
		f0 := 120 + 25*math.Sin(2*math.Pi*0.7*t)
		phase += 2 * math.Pi * f0 / sampleRate
		var sum float64
		for k := 1; k <= 24; k++ {
			fk := float64(k) * f0
			d1 := (fk - 600) / 250
			d2 := (fk - 1400) / 300
			d3 := (fk - 2600) / 400
			formant := 1 + 2*math.Exp(-d1*d1) + 1.5*math.Exp(-d2*d2) + math.Exp(-d3*d3)
			sum += (formant / float64(k)) * math.Sin(float64(k)*phase)
		}
		raw[i] = sum
		if a := math.Abs(sum); a > maxAbs {
			maxAbs = a
		}
	}
	pcm := make([]int16, n)
	var noise uint32 = 0x9e3779b9
	for i := 0; i < n; i++ {
		t := float64(i) / sampleRate
		tt := math.Mod(t, 0.42)
		env := 0.0
		if tt < 0.33 {
			env = 0.5 * (1 - math.Cos(2*math.Pi*tt/0.33))
		}
		env *= 0.75 + 0.25*math.Sin(2*math.Pi*1.3*t)
		noise = noise*1664525 + 1013904223
		nv := (float64(noise>>8)/float64(1<<24))*2 - 1
		v := (raw[i]/maxAbs)*12000*env + nv*346
		switch {
		case v > 32767:
			v = 32767
		case v < -32768:
			v = -32768
		}
		pcm[i] = int16(math.Round(v))
	}
	return pcm
}

func fecTestEncodeFrames(t *testing.T, enc uintptr, pcm []int16, frames int) [][]byte {
	t.Helper()
	pkts := make([][]byte, frames)
	var buf [1500]byte
	for i := 0; i < frames; i++ {
		data := encodePCM(enc, pcm[i*960:(i+1)*960], buf[:])
		if len(data) == 0 {
			t.Fatalf("frame %d encoded to an empty payload", i)
		}
		pkts[i] = append([]byte(nil), data...)
	}
	return pkts
}

func fecTestDecodeAll(t *testing.T, pkts [][]byte) [][]int16 {
	t.Helper()
	dec := newDecoder()
	if dec == 0 {
		t.Fatal("newDecoder returned 0")
	}
	defer oDecodeFree.Call(dec)
	refs := make([][]int16, len(pkts))
	var buf [5760]int16
	for i, p := range pkts {
		out := unpack(dec, p, buf[:])
		if len(out) != 960 {
			t.Fatalf("clean decode of frame %d returned %d samples, want 960", i, len(out))
		}
		refs[i] = append([]int16(nil), out...)
	}
	return refs
}

// fecTestLossFrames simulates losing pkts[lost] while pkts[lost+1] arrives.
// Branch A mirrors the FEC receiver: decode_fec=1 on the following packet for
// the missing frame, then a normal decode_fec=0 of that packet for its own
// slot. Branch B is the old PLC receiver: data=nil for the missing frame, then
// normal decode of the following packet. Both branches start from identical
// decoder history (frames 0..lost-1 decoded normally).
func fecTestLossFrames(t *testing.T, pkts [][]byte, lost int) (fecFrame, nextFecFrame, plcFrame, nextPlcFrame []int16) {
	t.Helper()
	if lost < 0 || lost+1 >= len(pkts) {
		t.Fatalf("loss index %d out of range for %d packets", lost, len(pkts))
	}
	fecDec := newDecoder()
	plcDec := newDecoder()
	if fecDec == 0 || plcDec == 0 {
		t.Fatal("newDecoder returned 0")
	}
	defer oDecodeFree.Call(fecDec)
	defer oDecodeFree.Call(plcDec)
	var buf [5760]int16
	for k := 0; k < lost; k++ {
		if n := len(unpack(fecDec, pkts[k], buf[:])); n == 0 {
			t.Fatalf("FEC-branch warmup frame %d failed", k)
		}
		if n := len(unpack(plcDec, pkts[k], buf[:])); n == 0 {
			t.Fatalf("PLC-branch warmup frame %d failed", k)
		}
	}
	out := unpackFEC(fecDec, pkts[lost+1], buf[:960])
	if len(out) != 960 {
		t.Fatalf("decode_fec=1 on packet %d returned %d samples, want 960", lost+1, len(out))
	}
	fecFrame = append([]int16(nil), out...)
	out = unpack(fecDec, pkts[lost+1], buf[:])
	if len(out) != 960 {
		t.Fatalf("normal decode of following packet %d after FEC returned %d samples, want 960", lost+1, len(out))
	}
	nextFecFrame = append([]int16(nil), out...)
	out = unpack(plcDec, nil, buf[:960])
	if len(out) != 960 {
		t.Fatalf("PLC for lost packet %d returned %d samples, want 960", lost, len(out))
	}
	plcFrame = append([]int16(nil), out...)
	out = unpack(plcDec, pkts[lost+1], buf[:])
	if len(out) != 960 {
		t.Fatalf("normal decode of following packet %d after PLC returned %d samples, want 960", lost+1, len(out))
	}
	nextPlcFrame = append([]int16(nil), out...)
	return fecFrame, nextFecFrame, plcFrame, nextPlcFrame
}

func fecTestMSE(a, b []int16) float64 {
	if len(a) != len(b) || len(a) == 0 {
		return math.Inf(1)
	}
	var sum float64
	for i := range a {
		d := float64(a[i]) - float64(b[i])
		sum += d * d
	}
	return sum / float64(len(a))
}

func fecTestCorrelation(a, b []int16) float64 {
	if len(a) != len(b) || len(a) == 0 {
		return 0
	}
	n := float64(len(a))
	var meanA, meanB float64
	for i := range a {
		meanA += float64(a[i])
		meanB += float64(b[i])
	}
	meanA /= n
	meanB /= n
	var cov, varA, varB float64
	for i := range a {
		da := float64(a[i]) - meanA
		db := float64(b[i]) - meanB
		cov += da * db
		varA += da * da
		varB += db * db
	}
	if varA == 0 || varB == 0 {
		return 0
	}
	return cov / math.Sqrt(varA*varB)
}

func fecTestRMS(a []int16) float64 {
	if len(a) == 0 {
		return 0
	}
	var sum float64
	for _, v := range a {
		x := float64(v)
		sum += x * x
	}
	return math.Sqrt(sum / float64(len(a)))
}

type fecTestLossMetrics struct {
	fecMSE, plcMSE           float64
	nextFecMSE, nextPlcMSE   float64
	fecCorr, plcCorr         float64
	nextFecCorr, nextPlcCorr float64
	// lbrrEvidence records that decode_fec=1 produced different PCM from PLC.
	// libopus exposes no LBRR-present flag; per its contract a packet without
	// FEC data is decoded "as if it were lost", so a difference is evidence
	// that redundancy was actually used.
	lbrrEvidence bool
}

// TestOpusInbandFECRecoversLostVoiceFrameBetterThanPLC is the quantitative
// proof that real libopus in-band FEC helps. The production encodeVoice stream
// (32 kbps, loss=10, DTX on, FEC on) is encoded from a voiced/syllabic signal.
// For every interior loss position it compares reconstructing the lost frame
// with decode_fec=1 on the next packet against PLC (data=nil), then decodes the
// next packet normally on the same decoder. Error and correlation are measured
// against the clean decode of the same frame.
func TestOpusInbandFECRecoversLostVoiceFrameBetterThanPLC(t *testing.T) {
	fecTestSetup(t)
	const frames = 120
	pcm := fecTestSpeechSignal(frames)
	enc := encodeVoice()
	if enc == 0 {
		t.Fatal("encodeVoice returned 0")
	}
	pkts := fecTestEncodeFrames(t, enc, pcm, frames)
	oFree.Call(enc)
	refs := fecTestDecodeAll(t, pkts)

	var rows []fecTestLossMetrics
	for lost := 2; lost < frames-2; lost++ {
		fecFrame, nextFecFrame, plcFrame, nextPlcFrame := fecTestLossFrames(t, pkts, lost)
		ref, refNext := refs[lost], refs[lost+1]
		rows = append(rows, fecTestLossMetrics{
			fecMSE:       fecTestMSE(fecFrame, ref),
			plcMSE:       fecTestMSE(plcFrame, ref),
			nextFecMSE:   fecTestMSE(nextFecFrame, refNext),
			nextPlcMSE:   fecTestMSE(nextPlcFrame, refNext),
			fecCorr:      fecTestCorrelation(fecFrame, ref),
			plcCorr:      fecTestCorrelation(plcFrame, ref),
			nextFecCorr:  fecTestCorrelation(nextFecFrame, refNext),
			nextPlcCorr:  fecTestCorrelation(nextPlcFrame, refNext),
			lbrrEvidence: !slices.Equal(fecFrame, plcFrame),
		})
	}

	var (
		allN, lbrrN, betterLBRR, noLBRRN           int
		fecMSE, plcMSE, nextFecMSE, nextPlcMSE     float64
		fecCorr, plcCorr, nextFecCorr, nextPlcCorr float64
		lFecMSE, lPlcMSE, lFecCorr, lPlcCorr       float64
		lNextFecCorr, lNextPlcCorr                 float64
		noLbrrFecMSE, noLbrrPlcMSE                 float64
	)
	for _, r := range rows {
		allN++
		fecMSE += r.fecMSE
		plcMSE += r.plcMSE
		nextFecMSE += r.nextFecMSE
		nextPlcMSE += r.nextPlcMSE
		fecCorr += r.fecCorr
		plcCorr += r.plcCorr
		nextFecCorr += r.nextFecCorr
		nextPlcCorr += r.nextPlcCorr
		if !r.lbrrEvidence {
			noLBRRN++
			noLbrrFecMSE += r.fecMSE
			noLbrrPlcMSE += r.plcMSE
			continue
		}
		lbrrN++
		lFecMSE += r.fecMSE
		lPlcMSE += r.plcMSE
		lFecCorr += r.fecCorr
		lPlcCorr += r.plcCorr
		lNextFecCorr += r.nextFecCorr
		lNextPlcCorr += r.nextPlcCorr
		if r.fecMSE < r.plcMSE {
			betterLBRR++
		}
	}
	mean := func(sum float64, n int) float64 {
		if n == 0 {
			return 0
		}
		return sum / float64(n)
	}
	allFecMSE, allPlcMSE := mean(fecMSE, allN), mean(plcMSE, allN)
	allNextFecMSE, allNextPlcMSE := mean(nextFecMSE, allN), mean(nextPlcMSE, allN)
	allFecCorr, allPlcCorr := mean(fecCorr, allN), mean(plcCorr, allN)
	allNextFecCorr, allNextPlcCorr := mean(nextFecCorr, allN), mean(nextPlcCorr, allN)
	lbrrFecMSE, lbrrPlcMSE := mean(lFecMSE, lbrrN), mean(lPlcMSE, lbrrN)
	lbrrFecCorr, lbrrPlcCorr := mean(lFecCorr, lbrrN), mean(lPlcCorr, lbrrN)
	lbrrNextFecCorr, lbrrNextPlcCorr := mean(lNextFecCorr, lbrrN), mean(lNextPlcCorr, lbrrN)

	t.Logf("single-loss positions=%d: lost-frame MSE FEC=%.0f PLC=%.0f (ratio %.3f); correlation FEC=%.4f PLC=%.4f", allN, allFecMSE, allPlcMSE, allFecMSE/allPlcMSE, allFecCorr, allPlcCorr)
	t.Logf("next-frame MSE after FEC=%.0f after PLC=%.0f (ratio %.3f); correlation after FEC=%.4f after PLC=%.4f", allNextFecMSE, allNextPlcMSE, allNextFecMSE/allNextPlcMSE, allNextFecCorr, allNextPlcCorr)
	t.Logf("LBRR-evident positions=%d/%d: lost-frame MSE FEC=%.0f PLC=%.0f (ratio %.3f); correlation FEC=%.4f PLC=%.4f; FEC better on %d/%d; next correlation FEC=%.4f PLC=%.4f", lbrrN, allN, lbrrFecMSE, lbrrPlcMSE, lbrrFecMSE/lbrrPlcMSE, lbrrFecCorr, lbrrPlcCorr, betterLBRR, lbrrN, lbrrNextFecCorr, lbrrNextPlcCorr)
	if noLBRRN > 0 {
		t.Logf("no-LBRR positions=%d: MSE FEC=%.0f PLC=%.0f (libopus returns concealment from decode_fec=1 when no LBRR is present)", noLBRRN, mean(noLbrrFecMSE, noLBRRN), mean(noLbrrPlcMSE, noLBRRN))
	}

	if allN != 116 {
		t.Fatalf("evaluated %d loss positions, want 116", allN)
	}
	if lbrrN < 60 {
		t.Fatalf("only %d/%d positions carried usable LBRR; the test signal must exercise real in-band FEC", lbrrN, allN)
	}
	if allFecMSE >= allPlcMSE*0.40 {
		t.Fatalf("FEC lost-frame MSE %.0f is not clearly below PLC MSE %.0f (want < 40%%)", allFecMSE, allPlcMSE)
	}
	if allFecCorr-allPlcCorr <= 0.10 {
		t.Fatalf("FEC correlation %.4f does not beat PLC %.4f by > 0.10", allFecCorr, allPlcCorr)
	}
	if allNextFecMSE >= allNextPlcMSE*0.30 {
		t.Fatalf("next frame after FEC MSE %.0f is not clearly below after-PLC MSE %.0f (want < 30%%)", allNextFecMSE, allNextPlcMSE)
	}
	if lbrrFecMSE >= lbrrPlcMSE*0.35 {
		t.Fatalf("LBRR positions: FEC MSE %.0f is not clearly below PLC MSE %.0f (want < 35%%)", lbrrFecMSE, lbrrPlcMSE)
	}
	if lbrrFecCorr-lbrrPlcCorr <= 0.15 {
		t.Fatalf("LBRR positions: FEC correlation %.4f does not beat PLC %.4f by > 0.15", lbrrFecCorr, lbrrPlcCorr)
	}
	if betterLBRR*10 < lbrrN*7 {
		t.Fatalf("FEC improved only %d/%d LBRR-bearing frames (want >= 70%%)", betterLBRR, lbrrN)
	}
}

// TestOpusFECThroughJitterRecoversOnceAndPlaysNextPacket drives a real encoded
// voice stream through the adaptive jitter buffer with FEC enabled and the
// production decodeJitterFrame path. Packet 10 is dropped; sequence numbers
// start at 65530 so playout crosses the 16-bit wrap around the loss.
func TestOpusFECThroughJitterRecoversOnceAndPlaysNextPacket(t *testing.T) {
	fecTestSetup(t)
	const (
		frames = 30
		lost   = 10
	)
	startSeq := uint16(65530) // variable so uint16 wrap-around is runtime arithmetic
	pcm := fecTestSpeechSignal(frames)
	enc := encodeVoice()
	if enc == 0 {
		t.Fatal("encodeVoice returned 0")
	}
	pkts := fecTestEncodeFrames(t, enc, pcm, frames)
	oFree.Call(enc)
	refs := fecTestDecodeAll(t, pkts)

	// Establish that this exact loss position really benefits from LBRR.
	fecFrame, nextFecFrame, plcFrame, _ := fecTestLossFrames(t, pkts, lost)
	if slices.Equal(fecFrame, plcFrame) {
		t.Fatalf("loss position %d shows no LBRR evidence (FEC output equals PLC); the test signal/position must be adjusted", lost)
	}
	fecMSE := fecTestMSE(fecFrame, refs[lost])
	plcMSE := fecTestMSE(plcFrame, refs[lost])
	fecCorr := fecTestCorrelation(fecFrame, refs[lost])
	plcCorr := fecTestCorrelation(plcFrame, refs[lost])
	if fecMSE >= plcMSE*0.5 || fecCorr-plcCorr < 0.10 {
		t.Fatalf("loss position %d: FEC MSE %.0f vs PLC MSE %.0f, correlation %.4f vs %.4f; not a clear FEC benefit", lost, fecMSE, plcMSE, fecCorr, plcCorr)
	}

	type arrival struct {
		seq     uint16
		payload []byte
		at      time.Duration
	}
	type outcome struct {
		action  audioJitterAction
		seq     uint16
		at      time.Duration
		payload []byte
		samples int
		pcm     []int16
	}
	arrivals := make([]arrival, 0, frames-1)
	for i := 0; i < frames; i++ {
		if i == lost {
			continue
		}
		arrivals = append(arrivals, arrival{seq: startSeq + uint16(i), payload: pkts[i], at: time.Duration(i*20) * time.Millisecond})
	}

	base := time.Unix(40000, 0)
	j := newAdaptiveAudioJitter()
	j.enableFEC()
	dec := newDecoder()
	if dec == 0 {
		t.Fatal("newDecoder returned 0")
	}
	defer oDecodeFree.Call(dec)
	var pcmBuf [5760]int16
	var outcomes []outcome
	next, consumed := 0, 0
	for t := time.Duration(0); t <= 3*time.Second && consumed < frames; t += audioJitterTick {
		for next < len(arrivals) && arrivals[next].at <= t {
			j.push(arrivals[next].seq, arrivals[next].payload, base.Add(arrivals[next].at))
			next++
		}
		d := j.next(base.Add(t))
		if d.action != audioJitterPlay && d.action != audioJitterFEC && d.action != audioJitterPLC {
			continue
		}
		pcmOut := decodeJitterFrame(j, dec, d, pcmBuf[:])
		outcomes = append(outcomes, outcome{action: d.action, seq: d.seq, at: t, payload: d.payload, samples: d.samples, pcm: append([]int16(nil), pcmOut...)})
		consumed++
	}
	if consumed != frames || len(outcomes) != frames {
		t.Fatalf("playout consumed %d frames in %d decisions, want %d", consumed, len(outcomes), frames)
	}

	for i, o := range outcomes {
		if o.seq != startSeq+uint16(i) {
			t.Fatalf("outcome %d covers seq %d, want %d", i, o.seq, startSeq+uint16(i))
		}
		switch {
		case i < lost:
			if o.action != audioJitterPlay {
				t.Fatalf("outcome %d action = %v, want Play", i, o.action)
			}
			if want := time.Duration(60+20*i) * time.Millisecond; o.at != want {
				t.Fatalf("outcome %d played at %v, want %v", i, o.at, want)
			}
			if !slices.Equal(o.pcm, refs[i]) {
				t.Fatalf("pre-loss frame %d did not decode like the clean reference", i)
			}
		case i == lost:
			if o.action != audioJitterFEC {
				t.Fatalf("lost slot action = %v, want FEC", o.action)
			}
			if !bytes.Equal(o.payload, pkts[lost+1]) {
				t.Fatalf("FEC reference is not packet %d", lost+1)
			}
			if o.at != 260*time.Millisecond {
				t.Fatalf("FEC slot played at %v, want 260 ms", o.at)
			}
		default:
			if o.action != audioJitterPlay {
				t.Fatalf("outcome %d action = %v, want Play", i, o.action)
			}
			// The loss triggers the existing adaptive +20 ms step, so the rest
			// of the stream resumes one step later without losing cadence.
			if want := time.Duration(80+20*i) * time.Millisecond; o.at != want {
				t.Fatalf("outcome %d played at %v, want %v", i, o.at, want)
			}
		}
	}
	// The reference packet must be played once on its own slot, never replayed
	// and never skipped. The FEC slot is the only extra decision.
	refSeq := startSeq + uint16(lost+1)
	refPlays := 0
	fecSlots := 0
	for _, o := range outcomes {
		if o.seq == refSeq && o.action == audioJitterPlay {
			refPlays++
		}
		if o.action == audioJitterFEC {
			fecSlots++
		}
	}
	if refPlays != 1 || fecSlots != 1 {
		t.Fatalf("reference packet played %d times and FEC ran %d times, want 1 and 1", refPlays, fecSlots)
	}
	if outcomes[lost+1].action != audioJitterPlay || outcomes[lost+1].seq != refSeq {
		t.Fatalf("slot after FEC = %+v, want Play of reference seq %d", outcomes[lost+1], refSeq)
	}
	// Same decoder state and order as the direct FEC branch: the FEC output is
	// bit-identical to a fresh decoder that ran decode_fec=1 after the same
	// history, and the following normal decode is bit-identical too.
	if !slices.Equal(outcomes[lost].pcm, fecFrame) {
		t.Fatal("jitter FEC frame differs from direct decode_fec=1 output: decoder state/order is wrong")
	}
	if !slices.Equal(outcomes[lost+1].pcm, nextFecFrame) {
		t.Fatal("normal decode of the following packet differs from direct decoder state after FEC")
	}
	if got := fecTestCorrelation(outcomes[lost].pcm, refs[lost]); got < 0.90 {
		t.Fatalf("jitter FEC recovered frame correlation = %.4f, want > 0.90", got)
	}
	t.Logf("FEC at seq %d (wrapped), reference packet seq %d played once: MSE FEC=%.0f vs PLC=%.0f, corr FEC=%.4f vs PLC=%.4f; next-frame corr after FEC=%.4f", outcomes[lost].seq, refSeq, fecMSE, plcMSE, fecCorr, plcCorr, fecTestCorrelation(nextFecFrame, refs[lost+1]))

	s := j.snapshot()
	if s.Accepted != frames-1 || s.Reordered != 0 || s.Late != 0 || s.Duplicates != 0 {
		t.Fatalf("accept/reorder/late/duplicate state: %+v", s)
	}
	if s.PLCFrames != 0 || s.FECAttempts != 1 || s.FECFrames != 1 || s.FECFallbacks != 0 || s.Resyncs != 0 {
		t.Fatalf("FEC/PLC counters: %+v, want one successful FEC and no PLC", s)
	}
	if s.DelayUps != 1 || s.DelayDowns != 0 || s.TargetDelayMs != 80 || s.CurrentDelayMs != 80 {
		t.Fatalf("adaptive state after FEC: %+v, want one up step to 80 ms", s)
	}
}

// TestOpusJitterTailLossDecodesPLCWithoutFEC covers a lost final packet: there
// is no following packet to carry FEC, so the real decoder must produce PLC.
func TestOpusJitterTailLossDecodesPLCWithoutFEC(t *testing.T) {
	fecTestSetup(t)
	const (
		frames   = 15
		startSeq = uint16(200)
	)
	pcm := fecTestSpeechSignal(frames)
	enc := encodeVoice()
	if enc == 0 {
		t.Fatal("encodeVoice returned 0")
	}
	pkts := fecTestEncodeFrames(t, enc, pcm, frames)
	oFree.Call(enc)

	base := time.Unix(41000, 0)
	j := newAdaptiveAudioJitter()
	j.enableFEC()
	dec := newDecoder()
	if dec == 0 {
		t.Fatal("newDecoder returned 0")
	}
	defer oDecodeFree.Call(dec)
	var pcmBuf [5760]int16
	type outcome struct {
		action  audioJitterAction
		seq     uint16
		at      time.Duration
		samples int
		pcm     []int16
	}
	var outcomes []outcome
	for t := time.Duration(0); t <= 2*time.Second; t += audioJitterTick {
		// Only packets 0..frames-2 arrive; the last frame is lost.
		if idx := int(t / (20 * time.Millisecond)); idx < frames-1 && t == time.Duration(idx*20)*time.Millisecond {
			j.push(startSeq+uint16(idx), pkts[idx], base.Add(t))
		}
		d := j.next(base.Add(t))
		if d.action != audioJitterPlay && d.action != audioJitterFEC && d.action != audioJitterPLC {
			continue
		}
		pcmOut := decodeJitterFrame(j, dec, d, pcmBuf[:])
		outcomes = append(outcomes, outcome{action: d.action, seq: d.seq, at: t, samples: d.samples, pcm: append([]int16(nil), pcmOut...)})
		if d.action == audioJitterPLC {
			break
		}
	}
	if len(outcomes) != frames {
		t.Fatalf("tail loss produced %d decisions, want %d (14 plays + 1 PLC)", len(outcomes), frames)
	}
	for i := 0; i < frames-1; i++ {
		o := outcomes[i]
		if o.action != audioJitterPlay || o.seq != startSeq+uint16(i) {
			t.Fatalf("play %d = %+v, want Play seq %d", i, o, startSeq+uint16(i))
		}
		if want := time.Duration(60+20*i) * time.Millisecond; o.at != want {
			t.Fatalf("play %d at %v, want %v", i, o.at, want)
		}
	}
	tail := outcomes[frames-1]
	if tail.action != audioJitterPLC || tail.seq != startSeq+frames-1 || tail.samples != 960 {
		t.Fatalf("tail decision = %+v, want PLC seq %d with 960 samples", tail, startSeq+frames-1)
	}
	if tail.at != 340*time.Millisecond {
		t.Fatalf("tail PLC at %v, want 340 ms", tail.at)
	}
	if len(tail.pcm) != 960 {
		t.Fatalf("real libopus PLC returned %d samples, want 960", len(tail.pcm))
	}
	s := j.snapshot()
	if s.FECAttempts != 0 || s.FECFrames != 0 || s.FECFallbacks != 0 || s.PLCFrames != 1 {
		t.Fatalf("tail loss counters: %+v, want PLC only and no FEC attempt", s)
	}
	if s.Accepted != frames-1 || s.Resyncs != 0 || s.Late != 0 || s.Duplicates != 0 || s.DelayUps != 1 || s.TargetDelayMs != 80 {
		t.Fatalf("tail loss state: %+v", s)
	}
	if len(j.pending) != 0 {
		t.Fatalf("tail loss left pending packets: %d", len(j.pending))
	}
}

// TestDecodeJitterFrameFECDecodeFailureFallsBackToPLC uses a corrupt FEC
// reference packet so libopus' decode_fec=1 call actually fails (returns a
// negative error code). decodeJitterFrame must then conceal with real PLC,
// record the fallback, and keep the reference packet for its own slot.
func TestDecodeJitterFrameFECDecodeFailureFallsBackToPLC(t *testing.T) {
	fecTestSetup(t)
	pcm := fecTestSpeechSignal(5)
	enc := encodeVoice()
	if enc == 0 {
		t.Fatal("encodeVoice returned 0")
	}
	pkts := fecTestEncodeFrames(t, enc, pcm, 5)
	oFree.Call(enc)
	corrupt := []byte{0xff, 0xff, 0xff}

	base := time.Unix(42000, 0)
	j := newAudioJitter(100 * time.Millisecond)
	j.enableFEC()
	j.push(0, pkts[0], base)
	j.push(2, corrupt, base)
	dec := newDecoder()
	if dec == 0 {
		t.Fatal("newDecoder returned 0")
	}
	defer oDecodeFree.Call(dec)
	var buf [5760]int16

	// Probe confirm this reference really makes libopus FEC decode fail.
	probe := newDecoder()
	if probe == 0 {
		t.Fatal("newDecoder returned 0")
	}
	defer oDecodeFree.Call(probe)
	if len(unpack(probe, pkts[0], buf[:])) != 960 {
		t.Fatal("probe could not decode the first packet")
	}
	if out := unpackFEC(probe, corrupt, buf[:960]); out != nil {
		t.Fatalf("corrupt reference unexpectedly decoded to %d samples; need a failing FEC reference", len(out))
	}

	d := j.next(base.Add(100 * time.Millisecond))
	if d.action != audioJitterPlay || d.seq != 0 {
		t.Fatalf("first slot: %+v, want Play seq 0", d)
	}
	if out := decodeJitterFrame(j, dec, d, buf[:]); len(out) != 960 {
		t.Fatalf("Play decode returned %d samples, want 960", len(out))
	}
	d = j.next(base.Add(120 * time.Millisecond))
	if d.action != audioJitterFEC || d.seq != 1 || !bytes.Equal(d.payload, corrupt) {
		t.Fatalf("gap slot: %+v, want FEC seq 1 with corrupt reference", d)
	}
	out := decodeJitterFrame(j, dec, d, buf[:])
	if len(out) != 960 {
		t.Fatalf("FEC fallback PLC returned %d samples, want 960", len(out))
	}
	s := j.snapshot()
	if s.FECAttempts != 1 || s.FECFrames != 0 || s.FECFallbacks != 1 || s.PLCFrames != 1 {
		t.Fatalf("FEC failure counters: %+v, want 1 attempt, 0 recovered, 1 fallback and 1 PLC", s)
	}
	if !j.nextAt.Equal(base.Add(140 * time.Millisecond)) {
		t.Fatalf("after FEC fallback: nextAt = %v, want 140 ms", j.nextAt)
	}
	if _, ok := j.pending[2]; !ok || len(j.pending) != 1 {
		t.Fatalf("FEC fallback consumed the reference packet: pending=%d", len(j.pending))
	}
}
