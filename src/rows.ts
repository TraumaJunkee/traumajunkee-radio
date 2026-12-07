import type { Output } from "./io.js";
import type { PlaybackStatus, Station } from "./models.js";
import { stationMenuOrder } from "./ordering.js";
import { mainMenuItems, pickerRow } from "./picker.js";

/** The slice of the radio service the row list needs. */
export interface RowsService {
  listStations(): Station[];
  /** Reads playback state under the registry lock, so it never races a start in progress. */
  statusUnderLock(): Promise<PlaybackStatus>;
}

/**
 * The hidden `__rows` command: prints the main menu's rows for the state as it is now, in
 * the order the menu itself uses. fzf runs it for `reload-sync` after a right-click, so the
 * list (the "Playback controls" row, the station order) follows what the click did.
 */
export async function runRowsCommand(service: RowsService, stdout: Output): Promise<number> {
  try {
    const stations = service.listStations();
    const playback = await service.statusUnderLock();
    const ordered = stationMenuOrder(stations, { nowPlayingId: playback.youtubeId });
    stdout.write(mainMenuItems(ordered, playback).map(pickerRow).join(""));
    return 0;
  } catch {
    // Printing nothing and failing lets fzf keep what it was showing.
    return 1;
  }
}
