import { Kysely } from 'kysely';

export async function up(db: Kysely<any>): Promise<void> {
  await db.schema
    .createTable('explorer_bookmarks')
    .addColumn('id', 'text', (col) => col.primaryKey().notNull())
    .addColumn('name', 'text', (col) => col.notNull())
    .addColumn('path', 'text', (col) => col.notNull())
    .addColumn('include_subfolders', 'integer', (col) => col.notNull().defaultTo(1))
    .addColumn('idx', 'integer', (col) => col.notNull())
    .execute();
  await db.schema.createIndex('idx_explorer_bookmarks_path').on('explorer_bookmarks').column('path').unique().execute();
}

export async function down(db: Kysely<any>): Promise<void> {
  await db.schema.dropIndex('idx_explorer_bookmarks_path').execute();
  await db.schema.dropTable('explorer_bookmarks').execute();
}
