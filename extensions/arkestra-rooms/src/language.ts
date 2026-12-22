/*---------------------------------------------------------------------------------------------
 *  Arkestra. The language of what Arkestra itself writes into the rooms: the briefings, the
 *  instructions and the notices. The agents answer in the user's language whichever it is.
 *  One per process: a page follows the setting and tells the room engine.
 *--------------------------------------------------------------------------------------------*/

export type RoomLanguage = 'en' | 'hu';

let current: RoomLanguage = 'en';

export function setRoomLanguage(language: string | undefined): void {
	current = language?.toLowerCase().startsWith('hu') ? 'hu' : 'en';
}

export function roomLanguage(): RoomLanguage {
	return current;
}

/** The text in the rooms' language: Hungarian, English. */
export function tr<T>(hu: T, en: T): T {
	return current === 'hu' ? hu : en;
}
