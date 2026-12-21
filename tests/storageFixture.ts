import { DatabaseSync, type SQLInputValue } from 'node:sqlite'
import { readFileSync } from 'node:fs'
import type { Database, MediaBucket } from '../community/media.ts'

export function fixture(schema='schema.sql') {
  const sqlite=new DatabaseSync(':memory:')
  sqlite.exec(readFileSync(new URL('../community/'+schema,import.meta.url),'utf8'))
  function prepare(text:string,args:SQLInputValue[]=[]) {
    const stmt=sqlite.prepare(text)
    return {
      bind:(...values:SQLInputValue[])=>prepare(text,values.map(v=>v instanceof ArrayBuffer?new Uint8Array(v):v)),
      async first(){ return stmt.get(...args)??null },
      async all(){ return {results:stmt.all(...args)} },
      async run(){ return {meta:stmt.run(...args)} },
    }
  }
  const DB={prepare,async batch(statements:ReturnType<typeof prepare>[]) {
    sqlite.exec('BEGIN')
    try { for (const s of statements) await s.run(); sqlite.exec('COMMIT') }
    catch (e) { sqlite.exec('ROLLBACK'); throw e }
  }} as unknown as Database
  const files=new Map<string,Uint8Array>()
  const MEDIA:MediaBucket={
    async put(k,b){ files.set(k,b) },async head(k){ return files.has(k)?{}:null },
    async get(k){ return files.has(k)?{body:new Response(Buffer.from(files.get(k)!)).body!}:null },
    async delete(keys){ for (const key of keys) files.delete(key) },
  }
  return {DB,MEDIA,files,sqlite}
}
