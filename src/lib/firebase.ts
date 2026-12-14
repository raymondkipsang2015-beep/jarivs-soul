import { initializeApp } from 'firebase/app';
import {
  getAuth,
  GoogleAuthProvider,
  signInWithPopup,
  signOut,
  User,
} from 'firebase/auth';
import {
  collection,
  deleteDoc,
  doc,
  getDoc,
  getDocFromServer,
  getDocs,
  getFirestore,
  limit,
  orderBy,
  query,
  serverTimestamp,
  setDoc,
  updateDoc,
  where,
} from 'firebase/firestore';
import firebaseConfig from '../../firebase-applet-config.json';
import {
  ChatMessage,
  ForgedSkill,
  MemoryCategory,
  MemoryEntry,
  PersistedDesktopTask,
  SoulConfig,
  TaskItem,
  TaskPriority,
  TaskStatus,
} from '../types/jarvis';

const app = initializeApp(firebaseConfig);
export const db = getFirestore(app, firebaseConfig.firestoreDatabaseId);
export const auth = getAuth(app);
const googleProvider = new GoogleAuthProvider();

export enum OperationType {
  CREATE = 'create',
  UPDATE = 'update',
  DELETE = 'delete',
  LIST = 'list',
  GET = 'get',
  WRITE = 'write',
}

export interface FirestoreErrorInfo {
  error: string;
  operationType: OperationType;
  path: string | null;
  authInfo: {
    userId?: string | null;
    email?: string | null;
    emailVerified?: boolean | null;
    isAnonymous?: boolean | null;
    tenantId?: string | null;
    providerInfo?: {
      providerId?: string | null;
      email?: string | null;
    }[];
  };
}

export function handleFirestoreError(
  error: unknown,
  operationType: OperationType,
  path: string | null,
): never {
  const errInfo: FirestoreErrorInfo = {
    error: error instanceof Error ? error.message : String(error),
    authInfo: {
      userId: auth.currentUser?.uid,
      email: auth.currentUser?.email,
      emailVerified: auth.currentUser?.emailVerified,
      isAnonymous: auth.currentUser?.isAnonymous,
      tenantId: auth.currentUser?.tenantId,
      providerInfo:
        auth.currentUser?.providerData?.map((provider) => ({
          providerId: provider.providerId,
          email: provider.email,
        })) || [],
    },
    operationType,
    path,
  };
  console.error('Firestore Error: ', JSON.stringify(errInfo));
  throw new Error(JSON.stringify(errInfo));
}

export async function testFirestoreConnection(): Promise<boolean> {
  try {
    await getDocFromServer(doc(db, 'test', 'connection'));
    return true;
  } catch (error) {
    if (error instanceof Error && error.message.includes('the client is offline')) {
      console.error('Please check your Firebase configuration.');
      return false;
    }
    return true;
  }
}

export async function signInWithGoogle(): Promise<User> {
  const result = await signInWithPopup(auth, googleProvider);
  return result.user;
}

export async function signOutUser(): Promise<void> {
  await signOut(auth);
}

function sanitizeId(raw: string): string {
  const cleaned = raw.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 120);
  return cleaned || `id_${Date.now()}`;
}

function clampStr(val: string, max: number, fallback = 'Untitled'): string {
  const trimmed = (val || '').trim();
  if (!trimmed) return fallback;
  return trimmed.slice(0, max);
}

export async function ensureUserAnchor(user: User): Promise<void> {
  const path = `users/${user.uid}`;
  const ref = doc(db, 'users', user.uid);
  try {
    const snap = await getDoc(ref);
    const displayName = clampStr(user.displayName || 'Workspace Owner', 120, 'Workspace Owner');
    if (!snap.exists()) {
      await setDoc(ref, {
        uid: user.uid,
        displayName,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
    } else if (snap.data()?.displayName !== displayName) {
      await updateDoc(ref, {
        displayName,
        updatedAt: serverTimestamp(),
      });
    }
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, path);
  }
}

export async function loadSoulConfig(uid: string): Promise<SoulConfig | null> {
  const path = `users/${uid}/soul/primary`;
  try {
    const snap = await getDoc(doc(db, 'users', uid, 'soul', 'primary'));
    if (!snap.exists()) return null;
    const d = snap.data();
    return {
      name: d.name,
      archetype: d.archetype,
      voiceName: d.voiceName,
      soulMarkdown: d.soulMarkdown,
      autonomyLevel: d.autonomyLevel,
    };
  } catch (error) {
    handleFirestoreError(error, OperationType.GET, path);
  }
}

export async function saveSoulConfig(uid: string, soul: SoulConfig): Promise<void> {
  const path = `users/${uid}/soul/primary`;
  const ref = doc(db, 'users', uid, 'soul', 'primary');
  try {
    const existing = await getDoc(ref);
    const payload = {
      ownerId: uid,
      name: clampStr(soul.name, 64, 'Jarvis-Soul'),
      archetype: soul.archetype,
      voiceName: soul.voiceName,
      soulMarkdown: clampStr(soul.soulMarkdown, 8000, '# SOUL.md'),
      autonomyLevel: soul.autonomyLevel,
    };
    if (!existing.exists()) {
      await setDoc(ref, {
        ...payload,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
    } else {
      await updateDoc(ref, {
        name: payload.name,
        archetype: payload.archetype,
        voiceName: payload.voiceName,
        soulMarkdown: payload.soulMarkdown,
        autonomyLevel: payload.autonomyLevel,
        updatedAt: serverTimestamp(),
      });
    }
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, path);
  }
}

export async function loadMemories(uid: string): Promise<MemoryEntry[]> {
  const path = `users/${uid}/memories`;
  try {
    const q = query(
      collection(db, 'users', uid, 'memories'),
      where('ownerId', '==', uid),
      orderBy('createdAt', 'desc'),
      limit(60),
    );
    const snap = await getDocs(q);
    return snap.docs.map((d) => {
      const data = d.data();
      return {
        id: d.id,
        fact: data.fact,
        category: data.category as MemoryCategory,
        source: data.source,
        createdAt: data.createdAt?.toDate?.()?.toISOString() || new Date().toISOString(),
      };
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, path);
  }
}

export async function createMemory(
  uid: string,
  id: string,
  fact: string,
  category: MemoryCategory,
  source: 'user' | 'jarvis',
): Promise<void> {
  const safeId = sanitizeId(id);
  const path = `users/${uid}/memories/${safeId}`;
  try {
    await setDoc(doc(db, 'users', uid, 'memories', safeId), {
      ownerId: uid,
      fact: clampStr(fact, 1000, 'Memory note'),
      category,
      source,
      createdAt: serverTimestamp(),
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.CREATE, path);
  }
}

export async function removeMemory(uid: string, memoryId: string): Promise<void> {
  const safeId = sanitizeId(memoryId);
  const path = `users/${uid}/memories/${safeId}`;
  try {
    await deleteDoc(doc(db, 'users', uid, 'memories', safeId));
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, path);
  }
}

export async function loadSkills(uid: string): Promise<ForgedSkill[]> {
  const path = `users/${uid}/skills`;
  try {
    const q = query(
      collection(db, 'users', uid, 'skills'),
      where('ownerId', '==', uid),
      orderBy('createdAt', 'asc'),
      limit(40),
    );
    const snap = await getDocs(q);
    return snap.docs.map((d) => {
      const data = d.data();
      return {
        id: d.id,
        name: data.name,
        description: data.description,
        instruction: data.instruction,
        kind: data.kind === 'executable' ? 'executable' : 'directive',
        code: typeof data.code === 'string' ? data.code : undefined,
        parametersJson: typeof data.parametersJson === 'string' ? data.parametersJson : undefined,
        testReport: typeof data.testReport === 'string' ? data.testReport : undefined,
        enabled: Boolean(data.enabled),
        createdAt: data.createdAt?.toDate?.()?.toISOString() || new Date().toISOString(),
        updatedAt: data.updatedAt?.toDate?.()?.toISOString() || new Date().toISOString(),
      };
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, path);
  }
}

export async function createSkillDoc(uid: string, skill: ForgedSkill): Promise<void> {
  const safeId = sanitizeId(skill.id);
  const path = `users/${uid}/skills/${safeId}`;
  try {
    const payload: Record<string, unknown> = {
      ownerId: uid,
      name: clampStr(skill.name, 80, 'Custom Skill'),
      description: clampStr(skill.description, 300, 'Custom instruction skill'),
      instruction: clampStr(skill.instruction, 2000, 'Follow user directive.'),
      kind: skill.kind === 'executable' ? 'executable' : 'directive',
      enabled: Boolean(skill.enabled),
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    };
    if (skill.code) {
      payload.code = clampStr(skill.code, 8000, '');
    }
    if (skill.parametersJson) {
      payload.parametersJson = clampStr(skill.parametersJson, 3000, '{}');
    }
    if (skill.testReport) {
      payload.testReport = clampStr(skill.testReport, 1000, '');
    }
    await setDoc(doc(db, 'users', uid, 'skills', safeId), payload);
  } catch (error) {
    handleFirestoreError(error, OperationType.CREATE, path);
  }
}

export async function toggleSkillDoc(uid: string, skillId: string, enabled: boolean): Promise<void> {
  const safeId = sanitizeId(skillId);
  const path = `users/${uid}/skills/${safeId}`;
  try {
    await updateDoc(doc(db, 'users', uid, 'skills', safeId), {
      enabled,
      updatedAt: serverTimestamp(),
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, path);
  }
}

export async function removeSkillDoc(uid: string, skillId: string): Promise<void> {
  const safeId = sanitizeId(skillId);
  const path = `users/${uid}/skills/${safeId}`;
  try {
    await deleteDoc(doc(db, 'users', uid, 'skills', safeId));
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, path);
  }
}

export async function loadTasks(uid: string): Promise<TaskItem[]> {
  const path = `users/${uid}/tasks`;
  try {
    const q = query(
      collection(db, 'users', uid, 'tasks'),
      where('ownerId', '==', uid),
      orderBy('createdAt', 'desc'),
      limit(60),
    );
    const snap = await getDocs(q);
    return snap.docs.map((d) => {
      const data = d.data();
      return {
        id: d.id,
        title: data.title,
        status: data.status as TaskStatus,
        priority: data.priority as TaskPriority,
        createdAt: data.createdAt?.toDate?.()?.toISOString() || new Date().toISOString(),
        updatedAt: data.updatedAt?.toDate?.()?.toISOString() || new Date().toISOString(),
      };
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, path);
  }
}

export async function createTaskDoc(
  uid: string,
  id: string,
  title: string,
  priority: TaskPriority,
): Promise<void> {
  const safeId = sanitizeId(id);
  const path = `users/${uid}/tasks/${safeId}`;
  try {
    await setDoc(doc(db, 'users', uid, 'tasks', safeId), {
      ownerId: uid,
      title: clampStr(title, 240, 'Untitled task'),
      status: 'open',
      priority,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.CREATE, path);
  }
}

export async function completeTaskDoc(uid: string, taskId: string): Promise<void> {
  const safeId = sanitizeId(taskId);
  const path = `users/${uid}/tasks/${safeId}`;
  try {
    await updateDoc(doc(db, 'users', uid, 'tasks', safeId), {
      status: 'completed',
      updatedAt: serverTimestamp(),
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, path);
  }
}

export async function removeTaskDoc(uid: string, taskId: string): Promise<void> {
  const safeId = sanitizeId(taskId);
  const path = `users/${uid}/tasks/${safeId}`;
  try {
    await deleteDoc(doc(db, 'users', uid, 'tasks', safeId));
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, path);
  }
}

export async function loadMessages(uid: string): Promise<ChatMessage[]> {
  const path = `users/${uid}/messages`;
  try {
    const q = query(
      collection(db, 'users', uid, 'messages'),
      where('ownerId', '==', uid),
      orderBy('createdAt', 'asc'),
      limit(60),
    );
    const snap = await getDocs(q);
    return snap.docs.map((d) => {
      const data = d.data();
      return {
        id: d.id,
        role: data.role,
        content: data.content,
        toolSummary: data.toolSummary,
        createdAt: data.createdAt?.toDate?.()?.toISOString() || new Date().toISOString(),
      };
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, path);
  }
}

export async function saveMessageDoc(uid: string, msg: ChatMessage): Promise<void> {
  const safeId = sanitizeId(msg.id);
  const path = `users/${uid}/messages/${safeId}`;
  try {
    const payload: Record<string, unknown> = {
      ownerId: uid,
      role: msg.role,
      content: clampStr(msg.content, 16000, '...'),
      createdAt: serverTimestamp(),
    };
    if (msg.toolSummary) {
      payload.toolSummary = clampStr(msg.toolSummary, 500, '');
    }
    await setDoc(doc(db, 'users', uid, 'messages', safeId), payload);
  } catch (error) {
    handleFirestoreError(error, OperationType.CREATE, path);
  }
}

export async function deleteMessageDoc(uid: string, messageId: string): Promise<void> {
  const safeId = sanitizeId(messageId);
  const path = `users/${uid}/messages/${safeId}`;
  try {
    await deleteDoc(doc(db, 'users', uid, 'messages', safeId));
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, path);
  }
}

export type { PersistedDesktopTask };

export async function loadDesktopTasks(uid: string): Promise<PersistedDesktopTask[]> {
  const path = `users/${uid}/desktopTasks`;
  try {
    const q = query(
      collection(db, 'users', uid, 'desktopTasks'),
      where('ownerId', '==', uid),
      orderBy('updatedAt', 'desc'),
      limit(30),
    );
    const snap = await getDocs(q);
    return snap.docs.map((d) => {
      const data = d.data();
      return {
        id: d.id,
        goal: data.goal,
        status: data.status,
        phase: data.phase,
        activeApp: typeof data.activeApp === 'string' ? data.activeApp : undefined,
        activeWindowTitle: typeof data.activeWindowTitle === 'string' ? data.activeWindowTitle : undefined,
        stepsSummary: typeof data.stepsSummary === 'string' ? data.stepsSummary : undefined,
        recoverySummary: typeof data.recoverySummary === 'string' ? data.recoverySummary : undefined,
        outcomeSummary: typeof data.outcomeSummary === 'string' ? data.outcomeSummary : undefined,
        error: typeof data.error === 'string' ? data.error : undefined,
        createdAt: data.createdAt?.toDate?.()?.toISOString() || new Date().toISOString(),
        updatedAt: data.updatedAt?.toDate?.()?.toISOString() || new Date().toISOString(),
      };
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, path);
  }
}

export async function saveDesktopTaskDoc(uid: string, task: PersistedDesktopTask): Promise<void> {
  const safeId = sanitizeId(task.id);
  const path = `users/${uid}/desktopTasks/${safeId}`;
  const ref = doc(db, 'users', uid, 'desktopTasks', safeId);
  try {
    const existing = await getDoc(ref);
    if (existing.exists() && (existing.data()?.status === 'completed' || existing.data()?.status === 'aborted')) {
      return;
    }
    const payload: Record<string, unknown> = {
      ownerId: uid,
      goal: clampStr(task.goal, 500, 'Desktop workflow'),
      status: task.status,
      phase: task.phase,
    };
    if (task.activeApp) payload.activeApp = clampStr(task.activeApp, 120, '');
    if (task.activeWindowTitle) payload.activeWindowTitle = clampStr(task.activeWindowTitle, 240, '');
    if (task.stepsSummary) payload.stepsSummary = clampStr(task.stepsSummary, 4000, '');
    if (task.recoverySummary) payload.recoverySummary = clampStr(task.recoverySummary, 2000, '');
    if (task.outcomeSummary) payload.outcomeSummary = clampStr(task.outcomeSummary, 1000, '');
    if (task.error) payload.error = clampStr(task.error, 1000, '');

    if (!existing.exists()) {
      await setDoc(ref, {
        ...payload,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
    } else {
      const updatePayload: Record<string, unknown> = {
        status: payload.status,
        phase: payload.phase,
        updatedAt: serverTimestamp(),
      };
      if (payload.activeApp) updatePayload.activeApp = payload.activeApp;
      if (payload.activeWindowTitle) updatePayload.activeWindowTitle = payload.activeWindowTitle;
      if (payload.stepsSummary) updatePayload.stepsSummary = payload.stepsSummary;
      if (payload.recoverySummary) updatePayload.recoverySummary = payload.recoverySummary;
      if (payload.outcomeSummary) updatePayload.outcomeSummary = payload.outcomeSummary;
      if (payload.error) updatePayload.error = payload.error;
      await updateDoc(ref, updatePayload);
    }
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, path);
  }
}

export async function deleteDesktopTaskDoc(uid: string, taskId: string): Promise<void> {
  const safeId = sanitizeId(taskId);
  const path = `users/${uid}/desktopTasks/${safeId}`;
  try {
    await deleteDoc(doc(db, 'users', uid, 'desktopTasks', safeId));
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, path);
  }
}
