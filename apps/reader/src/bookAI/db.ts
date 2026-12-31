import { IS_SERVER } from '@literal-ui/hooks'
import Dexie, { Table } from 'dexie'
import { v4 as uuidv4 } from 'uuid'

import type { BookChatMessage, BookConversation, BookDigest } from './types'

class BookAIDB extends Dexie {
  conversations!: Table<BookConversation, string>
  messages!: Table<BookChatMessage, string>
  digests!: Table<BookDigest, string>

  constructor() {
    super('flow-book-ai')
    this.version(1).stores({
      conversations: 'id, bookId, updatedAt',
      messages: 'id, conversationId, createdAt',
      digests: 'bookId, updatedAt',
    })
  }
}

const db = IS_SERVER ? null : new BookAIDB()

function requireDb(): BookAIDB {
  if (!db) throw new Error('Book AI storage is unavailable')
  return db
}

export function isBookAIStorageAvailable(): boolean {
  return !!db
}

export function conversationTitleFromMessage(
  text: string,
  fallback: string,
): string {
  const normalized = text.replace(/\s+/g, ' ').trim()
  if (!normalized) return fallback
  const chars = Array.from(normalized)
  if (chars.length <= 48) return normalized
  return `${chars.slice(0, 48).join('')}…`
}

let lastTimestamp = 0
export function nextTimestamp(): number {
  lastTimestamp = Math.max(Date.now(), lastTimestamp + 1)
  return lastTimestamp
}

export function createMessage(
  input: Omit<BookChatMessage, 'id' | 'createdAt'>,
): BookChatMessage {
  return {
    ...input,
    id: uuidv4(),
    createdAt: nextTimestamp(),
  }
}

export async function listConversations(
  bookId: string,
): Promise<BookConversation[]> {
  const rows = await requireDb()
    .conversations.where('bookId')
    .equals(bookId)
    .toArray()
  return rows.sort((a, b) => b.updatedAt - a.updatedAt)
}

export async function createConversation(
  bookId: string,
  title: string,
): Promise<BookConversation> {
  const now = nextTimestamp()
  const conversation: BookConversation = {
    id: uuidv4(),
    bookId,
    title,
    createdAt: now,
    updatedAt: now,
  }
  await requireDb().conversations.add(conversation)
  return conversation
}

export async function touchConversation(id: string): Promise<void> {
  await requireDb().conversations.update(id, { updatedAt: nextTimestamp() })
}

export async function renameConversation(
  id: string,
  title: string,
): Promise<void> {
  const trimmed = title.trim()
  if (!trimmed) return
  await requireDb().conversations.update(id, {
    title: trimmed,
    updatedAt: nextTimestamp(),
  })
}

export async function deleteConversation(id: string): Promise<void> {
  const database = requireDb()
  await database.transaction(
    'rw',
    database.conversations,
    database.messages,
    async () => {
      await database.messages.where('conversationId').equals(id).delete()
      await database.conversations.delete(id)
    },
  )
}

export async function listMessages(
  conversationId: string,
): Promise<BookChatMessage[]> {
  const rows = await requireDb()
    .messages.where('conversationId')
    .equals(conversationId)
    .toArray()
  return rows.sort((a, b) => a.createdAt - b.createdAt)
}

export async function addMessage(message: BookChatMessage): Promise<void> {
  await requireDb().messages.add(message)
}

export async function getDigest(
  bookId: string,
): Promise<BookDigest | undefined> {
  return requireDb().digests.get(bookId)
}

export async function saveDigest(digest: BookDigest): Promise<void> {
  await requireDb().digests.put(digest)
}

export async function deleteDigest(bookId: string): Promise<void> {
  await requireDb().digests.delete(bookId)
}

export async function deleteBookAI(bookId: string): Promise<void> {
  const database = requireDb()
  const conversations = await database.conversations
    .where('bookId')
    .equals(bookId)
    .toArray()
  const ids = conversations.map((conversation) => conversation.id)
  await database.transaction(
    'rw',
    database.conversations,
    database.messages,
    database.digests,
    async () => {
      if (ids.length > 0) {
        await database.messages.where('conversationId').anyOf(ids).delete()
      }
      await database.conversations.bulkDelete(ids)
      await database.digests.delete(bookId)
    },
  )
}
