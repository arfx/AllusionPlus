import { ID } from './id';

/** A folder shortcut shown in the Explorer section of Saved Searches. */
export interface ExplorerBookmarkDTO {
  id: ID;
  name: string;
  path: string;
  includeSubfolders: boolean;
  index: number;
}
