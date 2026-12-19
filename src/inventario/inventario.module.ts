import { Module } from '@nestjs/common';
import { MulterModule } from '@nestjs/platform-express';
import { TypeOrmModule } from '@nestjs/typeorm';
import { EngineModule } from '../engine/engine.module';
import { Projeto } from '../projetos/entities/projeto.entity';
import { Arvore } from './entities/arvore.entity';
import { Especie } from './entities/especie.entity';
import { EstatisticasProjeto } from './entities/estatisticas-projeto.entity';
import { InventarioController } from './inventario.controller';
import { InventarioService } from './inventario.service';
import { multerOptions } from './upload.config';

@Module({
  imports: [
    TypeOrmModule.forFeature([Projeto, Arvore, EstatisticasProjeto, Especie]),
    EngineModule,
    MulterModule.register(multerOptions),
  ],
  controllers: [InventarioController],
  providers: [InventarioService],
})
export class InventarioModule {}
