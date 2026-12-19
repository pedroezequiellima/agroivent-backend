import {
  BadRequestException,
  ConflictException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { isUUID } from 'class-validator';
import { Not, Repository } from 'typeorm';
import { PythonService } from '../engine/python.service';
import { Projeto, StatusProjeto } from '../projetos/entities/projeto.entity';
import { Arvore } from './entities/arvore.entity';
import { EstatisticasProjeto } from './entities/estatisticas-projeto.entity';
import { removerArquivoSeguro, validarAssinaturaXlsx } from './upload.config';

@Injectable()
export class InventarioService {
  private readonly logger = new Logger(InventarioService.name);

  constructor(
    @InjectRepository(Projeto)
    private readonly projetosRepository: Repository<Projeto>,
    @InjectRepository(Arvore)
    private readonly arvoresRepository: Repository<Arvore>,
    @InjectRepository(EstatisticasProjeto)
    private readonly estatisticasRepository: Repository<EstatisticasProjeto>,
    private readonly pythonService: PythonService,
  ) {}

  async processarArquivo(
    usuarioId: string,
    projetoId: string,
    file: Express.Multer.File,
  ) {
    try {
      // Todas as validações ficam DENTRO do try: o upload já está no disco
      // (o interceptor roda antes do handler) e o finally sempre o remove.
      if (!file?.path) throw new BadRequestException('Arquivo não enviado.');
      if (!isUUID(projetoId))
        throw new BadRequestException('Identificador de projeto inválido.');
      await validarAssinaturaXlsx(file.path);

      const projeto = await this.projetosRepository.findOne({
        where: { id: projetoId, usuarioId },
      });
      if (!projeto) {
        throw new NotFoundException('Projeto nao encontrado para este usuario');
      }

      // "Reserva" atômica: só um processamento por projeto ao mesmo tempo.
      const reserva = await this.projetosRepository.update(
        { id: projetoId, usuarioId, status: Not(StatusProjeto.PROCESSANDO) },
        { status: StatusProjeto.PROCESSANDO },
      );
      if (!reserva.affected) {
        throw new ConflictException('Este projeto já está sendo processado.');
      }

      try {
        await this.pythonService.executarProcessamento(file.path, projetoId);
      } catch (erro) {
        await this.marcarErro(usuarioId, projetoId);
        throw erro; // o PythonService já devolve uma mensagem segura ao cliente
      }

      await this.projetosRepository.update(
        { id: projetoId, usuarioId },
        { status: StatusProjeto.FINALIZADO },
      );
      return { projetoId, status: StatusProjeto.FINALIZADO };
    } finally {
      await removerArquivoSeguro(file?.path);
    }
  }

  private async marcarErro(
    usuarioId: string,
    projetoId: string,
  ): Promise<void> {
    try {
      await this.projetosRepository.update(
        { id: projetoId, usuarioId },
        { status: StatusProjeto.ERRO },
      );
    } catch (erro) {
      // Nunca esconder o erro original por causa de uma falha ao gravar o status
      this.logger.error(
        `Projeto ${projetoId}: não foi possível gravar status ERRO`,
        erro as Error,
      );
    }
  }

  async listarArvores(usuarioId: string, projetoId: string) {
    return this.arvoresRepository
      .createQueryBuilder('arvore')
      .innerJoin('arvore.projeto', 'projeto')
      .where('arvore.projetoId = :projetoId', { projetoId })
      .andWhere('projeto.usuarioId = :usuarioId', { usuarioId })
      .getMany();
  }

  async buscarEstatisticas(usuarioId: string, projetoId: string) {
    return this.estatisticasRepository
      .createQueryBuilder('estatisticas')
      .innerJoinAndSelect('estatisticas.projeto', 'projeto')
      .where('estatisticas.projetoId = :projetoId', { projetoId })
      .andWhere('projeto.usuarioId = :usuarioId', { usuarioId })
      .getOne();
  }
}
