//go:build windows && soundnative

package main

import "encoding/binary"

// Preserve the RTP clock across the player pipe. A raw H.264 stream can be
// interpreted as 25 fps when the capture card doesn't write timing info.
type videoMux struct {
	out            []byte
	videoCC, psiCC byte
	ticks          uint64
	last           uint32
	started        bool
}

func (m *videoMux) section(pid byte, data []byte) {
	packet := make([]byte, 188)
	for i := range packet {
		packet[i] = 0xff
	}
	copy(packet, []byte{0x47, 0x40, pid, 0x10 | m.psiCC, 0})
	copy(packet[5:], data)
	crc := uint32(0xffffffff)
	for _, v := range data {
		crc ^= uint32(v) << 24
		for i := 0; i < 8; i++ {
			if crc&0x80000000 != 0 {
				crc = crc<<1 ^ 0x04c11db7
			} else {
				crc <<= 1
			}
		}
	}
	binary.BigEndian.PutUint32(packet[5+len(data):], crc)
	m.out = append(m.out, packet...)
}
func (m *videoMux) wrap(b []byte, stamp uint32) []byte {
	m.out = m.out[:0]
	if m.started {
		m.ticks += uint64(stamp - m.last)
	}
	m.last = stamp
	if !m.started || containsNAL(b, 7) {
		m.section(0, []byte{0, 0xb0, 13, 0, 1, 0xc1, 0, 0, 0, 1, 0xe0, 0x64})
		m.section(100, []byte{2, 0xb0, 18, 0, 1, 0xc1, 0, 0, 0xe1, 0, 0xf0, 0, 0x1b, 0xe1, 0, 0xf0, 0})
		m.psiCC = (m.psiCC + 1) & 15
	}
	m.started = true
	clock := m.ticks
	pts := clock + 4500
	// Each received sample is one access unit. Use an unbounded video PES.
	hdr := []byte{0, 0, 1, 0xe0, 0, 0, 0x84, 0x80, 5, 0x21 | byte(pts>>29)&14, byte(pts >> 22), byte(pts>>14) | 1, byte(pts >> 7), byte(pts<<1) | 1, 0, 0, 0, 1, 9, 0xf0}
	for len(b) > 0 {
		var packet [188]byte
		packet[0] = 0x47
		packet[1] = 1
		packet[3] = 0x10 | m.videoCC
		m.videoCC = (m.videoCC + 1) & 15
		limit := 184
		if len(hdr) > 0 {
			packet[1] |= 0x40
			limit -= 8
		}
		n := min(len(b), limit-len(hdr))
		pad := 184 - len(hdr) - n
		if pad > 0 {
			packet[3] |= 0x20
			packet[4] = byte(pad - 1)
			for i := 6; i < 4+pad; i++ {
				packet[i] = 0xff
			}
			if len(hdr) > 0 {
				packet[5] = 0x10
				binary.BigEndian.PutUint32(packet[6:10], uint32(clock>>1))
				packet[10] = byte(clock<<7) | 0x7e
				packet[11] = 0
			}
		}
		copy(packet[4+pad:], hdr)
		copy(packet[188-n:], b[:n])
		b = b[n:]
		hdr = nil
		m.out = append(m.out, packet[:]...)
	}
	return m.out
}
