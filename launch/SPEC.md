# The missing flashcard

A developer adds Drive backups and sees a deleted French note return in Kardex.
The film follows the note “tout à fait” through real local app states. It uses a
disposable IndexedDB database and the SDK test transport for Google responses.

1920 × 1080 at 30 fps. 42 seconds. Original 120 BPM music, button taps and a
three-note resolution. No narration. Manrope 800 for 74–142 px headlines,
IBM Plex Mono 500 for 30–44 px labels. Paper #f5f8ff, cobalt #224ee9, ink
#091633. Keep live content within the inner 90 percent, key text in 80 percent.
Cut on the beat. Skip generic stock footage, dashboard mockups, glow and fake terminal logs.

| Frames | Beat |
| --- | --- |
| 0–119 | A flashcard disappears. Ask how to get it back. |
| 120–299 | Show the CDN and the widget using a single localStorage key. |
| 300–449 | Switch to the actual Kardex deck and its IndexedDB / OPFS adapter. |
| 450–659 | Click Drive sync, connect and back up. |
| 660–779 | Delete the first note. The deck drops to three. |
| 780–929 | Reveal revision two and the optional auto-sync control. |
| 930–1109 | Restore revision one, confirm replacement and show the recovered card. |
| 1110–1259 | Resolve to the protocol logo and public documentation. |

To reproduce, install GSAP 3.15.0 locally and copy dist/gsap.min.js to assets/.
Copy both .woff2 files from ../site into assets/. The OFL notices are in ../site. Run node score.mjs to build
the audio bed with FFmpeg. Preview and render with HyperFrames 0.10.41.
