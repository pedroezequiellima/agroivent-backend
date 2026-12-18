import { BadRequestException } from '@nestjs/common';
import type { MulterOptions } from '@nestjs/platform-express/multer/interfaces/multer-options.interface';
import { randomUUID } from 'crypto';
import { mkdirSync, promises as fs } from 'fs';
import { diskStorage } from 'multer';
import { extname, isAbsolute, relative, resolve, sep } from 'path';

/** Pasta temporária dos uploads (caminho absoluto, definido no servidor). */
export const UPLOAD_DIR = resolve(process.env.UPLOAD_DIR ?? './temp');

/** Tamanho máximo do arquivo em bytes (padrão: 10 MB). */
const limiteEnv = Number(process.env.UPLOAD_MAX_BYTES);
export const MAX_UPLOAD_BYTES =
  Number.isFinite(limiteEnv) && limiteEnv > 0 ? limiteEnv : 10 * 1024 * 1024;

const EXTENSAO_PERMITIDA = '.xlsx';
// O motor Python usa openpyxl, que só lê .xlsx (não lê .xls antigo).
const MIMES_PERMITIDOS = new Set([
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  'application/octet-stream',
]);

export const multerOptions: MulterOptions = {
  storage: diskStorage({
    destination: (_req, _file, cb) => {
      try {
        // 0o700: só o usuário do processo lê/escreve na pasta, quando criada.
        mkdirSync(UPLOAD_DIR, { recursive: true, mode: 0o700 });
        cb(null, UPLOAD_DIR);
      } catch (erro) {
        cb(erro as Error, UPLOAD_DIR);
      }
    },
    // Nome gerado pelo servidor: o "originalname" do cliente NUNCA entra no caminho
    filename: (_req, _file, cb) =>
      cb(null, `${randomUUID()}${EXTENSAO_PERMITIDA}`),
  }),

  fileFilter: (_req, file, cb) => {
    const extensao = extname(file.originalname).toLowerCase();
    if (
      extensao !== EXTENSAO_PERMITIDA ||
      !MIMES_PERMITIDOS.has(file.mimetype)
    ) {
      return cb(
        new BadRequestException('Envie uma planilha no formato .xlsx.'),
        false,
      );
    }
    cb(null, true);
  },

  limits: {
    fileSize: MAX_UPLOAD_BYTES, // excedeu => 413 automático
    files: 1,
    fields: 20,
    fieldSize: 64 * 1024,
    parts: 25,
  },
};

/** Garante que o caminho absoluto esteja estritamente dentro de UPLOAD_DIR. */
function resolverCaminhoSeguro(caminho: string): string | null {
  const absoluto = resolve(caminho);
  const relativo = relative(UPLOAD_DIR, absoluto);
  if (
    relativo === '' ||
    relativo === '..' ||
    relativo.startsWith(`..${sep}`) ||
    isAbsolute(relativo)
  ) {
    return null;
  }
  return absoluto;
}

/**
 * Extensão e MIME vêm do cliente e podem ser falsificados.
 * A assinatura ZIP é uma verificação inicial; o openpyxl valida o conteúdo da planilha.
 */
export async function validarAssinaturaXlsx(caminho: string): Promise<void> {
  const absoluto = resolverCaminhoSeguro(caminho);
  if (!absoluto) {
    throw new BadRequestException('Caminho de arquivo inválido.');
  }

  const arquivo = await fs.open(absoluto, 'r');
  try {
    const buf = Buffer.alloc(4);
    const { bytesRead } = await arquivo.read(buf, 0, 4, 0);
    const valido =
      bytesRead === 4 &&
      buf[0] === 0x50 &&
      buf[1] === 0x4b &&
      buf[2] === 0x03 &&
      buf[3] === 0x04;
    if (!valido) {
      throw new BadRequestException(
        'Arquivo inválido: não é uma planilha .xlsx.',
      );
    }
  } finally {
    await arquivo.close();
  }
}

/** Remove o temporário sem nunca lançar erro e sem sair da pasta de uploads. */
export async function removerArquivoSeguro(caminho?: string): Promise<void> {
  if (!caminho) return;
  const absoluto = resolverCaminhoSeguro(caminho);
  if (!absoluto) return;
  try {
    await fs.unlink(absoluto);
  } catch {
    /* já removido ou inexistente */
  }
}
