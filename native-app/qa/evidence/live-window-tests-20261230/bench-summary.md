# SoundIsle gdigrab baseline (synthetic windows)

- generated: 2026-12-29T21:35:34Z
- ffmpeg: ffmpeg version 9.1-essentials_build-www.gyan.dev Copyright (c) 2000-2026 the FFmpeg developers
- capture: 4s after 0.7s warmup; gdigrab title= only; draw_mouse=0; libx264 1280x720; app-style 720p settings
- artifacts: `C:\Users\Administrator\Documents\deepseek-harness\default-workspace\native-app\qa\capture\results\gdigrab-20261230-053309`

| fps | scenario | window painted fps | ffmpeg out frames | out fps (wall) | progress fps | showinfo fps | speed | ffmpeg CPU % (1 core) | target CPU % | system CPU % | unique frames | mean abs diff | occluder top | target stole focus |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| 60 | visible | 60.05 | 239 | 58.71 | 60.95 | 59.87 | 1.02x | 11.5 | 6.1 | 35.6 | 239 | 56.68 | n/a | no |
| 60 | occluded | 60.11 | 234 | 57.62 | 59.54 | 58.74 | 1.01x | 23.1 | 8.1 | 47.9 | 234 | 55.95 | yes | no |
| 90 | visible | 90.11 | 289 | 71.00 | 72.88 | 72.13 | 1.01x | 23.0 | 12.3 | 42.2 | n/a | n/a | n/a | no |
| 90 | occluded | n/a | n/a | n/a | n/a | n/a | n/a | n/a | n/a | n/a | n/a | n/a | no | no |

## Notes

- `window painted fps` is the synthetic window's own OnPaint count / elapsed (target `--fps` 60 or 90).
- `out fps (wall)` = ffmpeg output frames / measured wall time; `progress fps` is ffmpeg's own field; `showinfo fps` derives from filter frame pts.
- Occlusion test overlays a second non-activating synthetic window exactly over the target and verifies `WindowFromPoint` returns the occluder before capture; if gdigrab still shows high motion, gdigrab is reading the window surface rather than occluded screen pixels.
- Errors: fps90-occluded: RuntimeError: occluder is not on top at target center (top=0x130410, occluder=0x4114A); refusing to measure occlusion
