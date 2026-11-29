// Должен выполниться до загрузки @solana/* (их модули используют Buffer при импорте).
import { Buffer } from "buffer";
(globalThis as any).Buffer ??= Buffer;
