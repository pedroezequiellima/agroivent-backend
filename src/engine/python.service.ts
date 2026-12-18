import {
  BadRequestException,
  GatewayTimeoutException,
  Injectable,
  InternalServerErrorException,
  Logger,
} from '@nestjs/common';
import { spawn } from 'child_process';
import { join } from 'path';

export interface OpcoesProcessamento {
  tipoInventario?: 'CENSO_100' | 'AMOSTRAGEM' | 'RCF';
  fatorForma?: number;
  fatorEmpilhamento?: number;
  areaTotalProjeto?: number;
  areaParcela?: number;
  dmc?: number;
  tipoReferenciaDmc?: 'CAP' | 'DAP';
}

const inteiroPositivo = (valor: string | undefined, padrao: number): number => {
  const n = Number(valor);
  return Number.isInteger(n) && n > 0 ? n : padrao;
};

const TIMEOUT_MS = inteiroPositivo(process.env.PYTHON_TIMEOUT_MS, 120_000);
const PYTHON_BIN = process.env.PYTHON_BIN ?? 'python';
const MAX_STDOUT_BYTES = 10 * 1024 * 1024;
const MAX_STDERR_CHARS = 64 * 1024;
const PREFIXO_VALIDACAO = 'ERRO_VALIDACAO:';

// O processo filho recebe SÓ o que precisa. JWT_SECRET e outras chaves ficam de fora.
const VARIAVEIS_PERMITIDAS = [
  'PATH',
  'DATABASE_URL',
  'HOME',
  'TMPDIR',
  'TEMP',
  'TMP',
  'LANG',
  'SYSTEMROOT',
];

/** Faixas PROVISÓRIAS: o responsável técnico deve confirmar os limites reais. */
function faixa(nome: string, valor: number, min: number, max: number): number {
  if (
    typeof valor !== 'number' ||
    !Number.isFinite(valor) ||
    !(valor > min && valor <= max)
  ) {
    throw new BadRequestException(
      `Parâmetro "${nome}" fora da faixa permitida (> ${min} e <= ${max}).`,
    );
  }
  return valor;
}

@Injectable()
export class PythonService {
  private readonly logger = new Logger(PythonService.name);

  executarProcessamento(
    arquivoPath: string,
    projetoId: string,
    opcoes?: OpcoesProcessamento,
  ): Promise<string> {
    return new Promise((resolve, reject) => {
      // Se lançar aqui dentro do executor, a Promise é rejeitada normalmente
      const parametros = {
        tipoInventario: opcoes?.tipoInventario ?? 'AMOSTRAGEM',
        fatorForma: faixa('fatorForma', opcoes?.fatorForma ?? 0.7, 0, 1),
        fatorEmpilhamento: faixa(
          'fatorEmpilhamento',
          opcoes?.fatorEmpilhamento ?? 1.5,
          0,
          3,
        ),
        areaTotalProjeto: faixa(
          'areaTotalProjeto',
          opcoes?.areaTotalProjeto ?? 1,
          0,
          1_000_000,
        ),
        areaParcela: faixa(
          'areaParcela',
          opcoes?.areaParcela ?? 400,
          0,
          100_000,
        ),
        dmc: faixa('dmc', opcoes?.dmc ?? 50, 0, 500),
        tipoReferenciaDmc: opcoes?.tipoReferenciaDmc ?? 'CAP',
      };

      const scriptPath = join(
        process.cwd(),
        'src',
        'engine',
        'scripts',
        'main.py',
      );
      const args = [
        scriptPath,
        '--arquivo',
        arquivoPath,
        '--projeto',
        projetoId,
        '--tipo_inventario',
        parametros.tipoInventario,
        '--fator_forma',
        String(parametros.fatorForma),
        '--fator_empilhamento',
        String(parametros.fatorEmpilhamento),
        '--area_total_projeto',
        String(parametros.areaTotalProjeto),
        '--area_parcela',
        String(parametros.areaParcela),
        '--dmc',
        String(parametros.dmc),
        '--tipo_referencia_dmc',
        parametros.tipoReferenciaDmc,
      ];

      const env: NodeJS.ProcessEnv = {
        PYTHONUNBUFFERED: '1',
        PYTHONDONTWRITEBYTECODE: '1',
        PYTHONIOENCODING: 'utf-8',
      };
      for (const chave of VARIAVEIS_PERMITIDAS) {
        if (process.env[chave] !== undefined) env[chave] = process.env[chave];
      }

      const python = spawn(PYTHON_BIN, args, {
        env,
        cwd: process.cwd(),
        shell: false,
        stdio: ['ignore', 'pipe', 'pipe'],
      });

      let stdout = '';
      let stdoutBytes = 0;
      let stderr = '';
      let estourouSaida = false;
      let estourouTempo = false;
      let finalizado = false;

      const timer = setTimeout(() => {
        estourouTempo = true;
        python.kill('SIGKILL');
      }, TIMEOUT_MS);

      const finalizar = (acao: () => void) => {
        if (finalizado) return;
        finalizado = true;
        clearTimeout(timer);
        acao();
      };

      python.stdout.on('data', (chunk: Buffer) => {
        stdoutBytes += chunk.length;
        if (stdoutBytes > MAX_STDOUT_BYTES) {
          estourouSaida = true;
          python.kill('SIGKILL');
          return;
        }
        stdout += chunk.toString('utf-8');
      });

      python.stderr.on('data', (chunk: Buffer) => {
        if (stderr.length < MAX_STDERR_CHARS) {
          stderr += chunk
            .toString('utf-8')
            .slice(0, MAX_STDERR_CHARS - stderr.length);
        }
      });

      // Ex.: executável "python" não encontrado. Sem este handler a Promise ficaria pendente.
      python.on('error', (erro) => {
        this.logger.error(
          `Falha ao iniciar o processo Python: ${erro.message}`,
        );
        finalizar(() =>
          reject(
            new InternalServerErrorException(
              'Falha no processamento da planilha.',
            ),
          ),
        );
      });

      python.on('close', (code, signal) => {
        finalizar(() => {
          if (estourouTempo) {
            this.logger.error(
              `Projeto ${projetoId}: Python excedeu ${TIMEOUT_MS} ms e foi encerrado.`,
            );
            return reject(
              new GatewayTimeoutException(
                'O processamento excedeu o tempo limite.',
              ),
            );
          }
          if (estourouSaida) {
            this.logger.error(
              `Projeto ${projetoId}: saída do Python excedeu ${MAX_STDOUT_BYTES} bytes.`,
            );
            return reject(
              new InternalServerErrorException(
                'Falha no processamento da planilha.',
              ),
            );
          }
          if (code === 0) return resolve(stdout.trim());

          // Mensagens de validação são escritas por NÓS no Python (prefixo fixo): seguras para o cliente
          const linha = stderr
            .split('\n')
            .find((l) => l.startsWith(PREFIXO_VALIDACAO));
          if (linha) {
            const mensagem = linha
              .slice(PREFIXO_VALIDACAO.length)
              .replace(/[\r\n\t]+/g, ' ')
              .trim()
              .slice(0, 300);
            return reject(
              new BadRequestException(mensagem || 'Planilha inválida.'),
            );
          }

          // Qualquer outra falha: detalhes só no log, cliente recebe mensagem genérica
          this.logger.error(
            `Projeto ${projetoId}: Python saiu com code=${code} signal=${signal}\n${stderr}`,
          );
          reject(
            new InternalServerErrorException(
              'Falha no processamento da planilha.',
            ),
          );
        });
      });
    });
  }
}
