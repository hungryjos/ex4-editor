# EX-4 editor (unofficial)

A browser-based editor for the BOSS EX-4, using Web MIDI. Nothing to install.

> **Unofficial project.** Not affiliated with, endorsed by or supported by Roland Corporation or BOSS.
> BOSS and Roland are trademarks of Roland Corporation; they are used here only to say which device
> this editor works with.
>
> **Use at your own risk.** This editor writes directly to your pedal's memories. It was built by reading
> the pedal's SysEx data; parts of it are still guesswork. Always make a backup first. The authors accept
> no liability for lost settings, damage or any other consequence (see LICENSE).

## Big update – 15 December 2026

This is a **major update** compared to the previous version (11 December 2026). Much of the editor was rebuilt, and
it can now also change **SYSTEM settings** (which apply to the whole pedal) and **move memories** on the pedal.

> ⚠️ **Make a full backup before you use this version**: More → Read range from the pedal (U001–U128), then
> Save as .syx, and on the SYSTEM page save a SYSTEM backup as well. New features always carry more risk.
> Using the editor is entirely **at your own risk**.

What changed since the previous version:
- **New chain view**: a row of blocks in the color of each effect type, each with an on/off switch. Drag a block by
  its grip to change the order; the selected block opens large below the row.
- **STRUCTURE** (SERIAL1, SERIAL2, PARALLEL1–3) can be set. The chain shows the A and B branches, and blocks can be
  dragged between them. NS1, NS2 and FV move with the effect they belong to.
- **Mixer in the chain**: A and B LEVEL blocks, and A/B BALANCE as a vertical slider that snaps to 50:50
  (double-click resets it). SPREAD is hidden when S/R MODE is SEND/RETURN.
- **MASTER block** next to the chain opens the MASTER settings.
- **SYSTEM page is editable**: INPUT SET with your own name per set, TYPE and GAIN per set, GLOBAL EQ, PLAY OPTION,
  EXP HOLD, LOCK, COLOR and OUT LEVEL. Each change shows the bytes first and is read back from the pedal.
  SYSTEM backup as .syx.
- **Memories**: drag a memory in the list to move it (the others shift along); copy, swap and compare memories;
  **All to EX-4…** sends every changed memory in one go.
- **Controls**: knobs for numbers, a list with lamps for named choices, a panel per category to pick the effect type.
- Smaller fixes: DELAY TWIST shows only the parameters of the chosen type; page tabs are plain navigation.

See **What's new** in the editor for the full history.

## Requirements
- **Chrome or Edge** on desktop (Safari and Firefox do not offer Web MIDI with SysEx).
- The EX-4 connected by USB.
- The page must be served over https or from localhost (Web MIDI requirement). Locally:
  `python3 -m http.server` in this folder, then open http://localhost:8000/.

## Use
See **help.html** (the Help button in the editor) for a short how-to.

1. **Connect MIDI** and allow MIDI access (with SysEx). The editor reads the names of all memories.
2. Pick a memory: the editor reads its current content from the pedal (read only).
3. Edit, then **Send to EX-4…**. A dialog shows exactly what changes and what will be sent; nothing is
   sent without that confirmation.
4. **More**: save the dump as .syx, open a .syx, read a range of memories, receive a BULK DUMP,
   and live editing of the temporary sound.

## Before you write anything
- **Make a backup**: More → Read range from the pedal (U001–U128), then Save as .syx.
- “Send to EX-4” overwrites the stored memory immediately. Afterwards the editor reselects that memory with a
  Program Change on the MIDI channel set under **More** (default 1; set it to your EX-4's RX channel).
- Bytes the editor does not know are left unchanged.

## About the mapping
`mapping.json` describes the SysEx addresses and parameters. Each item has a `status`:
`confirmed` (checked on the pedal), `assumed` or `unknown`. Values that are not confirmed are marked
with a ? in the editor. Corrections and additions are welcome.

## Offline use

Click **⬇ Offline** in the editor to download `ex4-editor-offline.html`: the whole editor in one file. Open it with a
double-click in Chrome or Edge on Windows or Mac; it needs no internet and no installation. The source code is here
under the MIT license, so the editor stays usable and can be continued by anyone, whatever happens to this page.

## Support
The editor is free. If it saves you time, you can support it with a small donation:
**[ex4.graffictraffic.be](https://ex4.graffictraffic.be)** (secure payment via Mollie).

Learning songs or building sounds from a recording? [LALAL.AI](https://www.lalal.ai/pricing/?fp_ref=steven-1fcf5a)
splits a track into stems (bass, guitar, vocals, drums). This is an affiliate link: it costs you nothing extra
and supports the editor.

## License
MIT, see LICENSE.
