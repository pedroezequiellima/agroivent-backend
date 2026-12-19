# Resumo técnico do backend AgroIvent

Este documento descreve a organização do banco de dados, o motor de cálculo e os controles de segurança identificados no código. É uma leitura estática do repositório, não uma auditoria de segurança nem uma validação da configuração do ambiente de produção.

## 1. Banco de dados

### Tecnologia e conexão

- **Banco:** PostgreSQL. O driver `pg` aparece nas dependências do projeto.
- **Conexão:** variável de ambiente `DATABASE_URL`; não coloque credenciais diretamente no código ou neste documento.
- **ORM principal:** TypeORM, integrado ao NestJS.
- **Onde a configuração efetiva é montada:** [src/app.module.ts](src/app.module.ts), usando `TypeOrmModule.forRootAsync` e `ConfigService`.
- **Configuração adicional:** [src/database/database.config.ts](src/database/database.config.ts) exporta uma configuração estática, mas não é a configuração efetivamente passada ao TypeORM em `AppModule` no estado atual. Ela também tem valores diferentes, portanto convém removê-la ou alinhá-la para evitar confusão.

A aplicação carrega entidades automaticamente (`autoLoadEntities`). No `AppModule`, a sincronização automática (`synchronize`) fica habilitada em desenvolvimento ou quando a URL aponta para `localhost`, e desabilitada nos demais casos. Não encontrei arquivos de migrations no repositório. Em produção, mudanças de esquema devem ser controladas por migrations ou por um processo explícito de implantação do banco, e não por sincronização automática.

### Entidades/tabelas representadas

| Tabela                 | Entidade                                                                                                         | Finalidade e relações principais                                                   |
| ---------------------- | ---------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------- |
| `perfis`               | [src/perfis/entities/perfil.entity.ts](src/perfis/entities/perfil.entity.ts)                                     | Usuários/perfis; email único e hash da senha. Um perfil pode ter vários projetos.  |
| `projetos`             | [src/projetos/entities/projeto.entity.ts](src/projetos/entities/projeto.entity.ts)                               | Dados e estado do projeto; pertence a um perfil.                                   |
| `arvores`              | [src/inventario/entities/arvore.entity.ts](src/inventario/entities/arvore.entity.ts)                             | Medidas e resultados por árvore; pertence a um projeto.                            |
| `especies`             | [src/inventario/entities/especie.entity.ts](src/inventario/entities/especie.entity.ts)                           | Catálogo de espécies, consultado pelo motor para associar nome comum e científico. |
| `estatisticas_projeto` | [src/inventario/entities/estatisticas-projeto.entity.ts](src/inventario/entities/estatisticas-projeto.entity.ts) | Estatísticas agregadas do inventário; relação um-para-um com projeto.              |

As operações comuns da API usam repositórios TypeORM, por exemplo em [src/projetos/projetos.service.ts](src/projetos/projetos.service.ts). O motor Python usa SQLAlchemy e comandos SQL parametrizados para ler espécies e gravar árvores/estatísticas, em [src/engine/scripts/processor.py](src/engine/scripts/processor.py). Os valores são passados como parâmetros, em vez de concatenados diretamente ao SQL.

### Atenção ao esquema geográfico

O processador tenta gravar uma coluna `localizacao` por meio de `ST_GeogFromText`, o que pressupõe suporte PostGIS e uma coluna compatível no PostgreSQL. A entidade `Arvore`, porém, declara `coordenada_x` e `coordenada_y`, mas não declara `localizacao`. Confirme o esquema real e alinhe a entidade, a coluna SQL e a extensão PostGIS antes de depender desse caminho; do contrário, o `INSERT` pode falhar.

## 2. Motor de cálculo

### Organização e fluxo

- [src/engine/python.service.ts](src/engine/python.service.ts): serviço NestJS que inicia o Python como processo filho e repassa caminho do arquivo, projeto e parâmetros.
- [src/engine/scripts/main.py](src/engine/scripts/main.py): interpreta os argumentos e monta a configuração do processamento.
- [src/engine/scripts/processor.py](src/engine/scripts/processor.py): leitura da planilha, validação, cálculo, persistência e exportação de resultados.
- Dependências Python: [src/engine/scripts/requirements.txt](src/engine/scripts/requirements.txt) (`pandas`, `scipy`, `sqlalchemy`, `openpyxl` e driver PostgreSQL).

O fluxo detecta o cabeçalho nas primeiras linhas da planilha, reconhece aliases de colunas, usa altura comercial ou altura total como alternativa e descarta linhas sem CAP ou altura válida. Em seguida calcula medidas dendrométricas, associa espécies, classifica árvores pelo DMC, grava os registros e estatísticas, gera quadros e exporta arquivos JSON/CSV para `src/engine/scripts/outputs`.

### Fórmulas implementadas

Com CAP e CNB em centímetros, alturas em metros e áreas em metros quadrados:

$$
DAP = \frac{CAP}{\pi}, \qquad DNB = \frac{CNB}{\pi}
$$

$$
G_{1,3} = \frac{\pi \cdot DAP^2}{40000}, \qquad
G_{0,3} = \frac{\pi \cdot DNB^2}{40000}
$$

$$
V_{cil} = G_{1,3} \cdot H, \qquad
V_{real} = V_{cil} \cdot f, \qquad
V_{st} = V_{real} \cdot f_{emp}
$$

O motor também estima peso verde e seco a partir de densidade informada ou padrão, classifica o DAP em classes diamétricas e define `EXPLORAR` ou `REMANESCENTE` comparando CAP ou DAP com o DMC. Para amostragem, converte volume por parcela para hectare usando $10.000 / área\_parcela$ e estima erro amostral com a distribuição t de Student. O código usa confiança de 90% e trata 20% como erro admissível para a intensidade recomendada. Também monta quadros por espécie, classe diamétrica, produto e fitossociologia (inclui IVI).

### Parâmetros padrão e pontos a conferir

O serviço NestJS usa por padrão inventário `AMOSTRAGEM`, fator de forma `0,7`, fator de empilhamento `1,5`, área do projeto `1`, área da parcela `400`, DMC `50` e referência do DMC `CAP`. A rota atual chama o processamento sem fornecer opções, então esses padrões são os usados por ela.

Há divergência no próprio código: comentários e memória de cálculo do processador citam fator de empilhamento `0,6`, enquanto o serviço NestJS envia `1,5`; o valor de densidade padrão também é `0,7`. Esses fatores influenciam diretamente resultados físicos e devem ser confirmados com a metodologia técnica do projeto. O ramo `RCF` atribui totais de produto a campos com nomes de estatísticas amostrais, então a interpretação desses campos deve ser revisada com o responsável pelo método.

## 3. Segurança observada

### Controles já presentes

- Um `JwtAuthGuard` global protege as rotas; login e registro são explicitamente públicos. O token expira em 8 horas e o segredo é exigido via `JWT_SECRET` ([src/auth/auth.module.ts](src/auth/auth.module.ts), [src/auth/jwt.strategy.ts](src/auth/jwt.strategy.ts)).
- Senhas são armazenadas com bcrypt (custo 10), e o campo de hash não é selecionado por padrão nas consultas da entidade de perfil ([src/auth/auth.service.ts](src/auth/auth.service.ts), [src/perfis/entities/perfil.entity.ts](src/perfis/entities/perfil.entity.ts)).
- O `ValidationPipe` global remove campos não permitidos, transforma DTOs e rejeita propriedades extras. Os DTOs validam campos de autenticação e projeto ([src/main.ts](src/main.ts), [src/auth/dto/register.dto.ts](src/auth/dto/register.dto.ts), [src/projetos/dto/create-projeto.dto.ts](src/projetos/dto/create-projeto.dto.ts)).
- Há rate limit global: 10 requisições por minuto e 50 por 10 minutos, configurado em [src/app.module.ts](src/app.module.ts).
- As consultas de projetos, árvores e estatísticas associam os dados ao usuário autenticado. O upload também verifica se o projeto pertence ao usuário antes de processar ([src/projetos/projetos.service.ts](src/projetos/projetos.service.ts), [src/inventario/inventario.service.ts](src/inventario/inventario.service.ts)).
- Na configuração efetiva do banco, SSL estrito é habilitado para conexões que não são locais; sincronização automática fica desabilitada fora do ambiente de desenvolvimento/local.

### Riscos e melhorias prioritárias

1. **CORS aberto:** [src/main.ts](src/main.ts) chama `enableCors()` sem restringir origens. Em produção, configure uma lista explícita de origens e métodos/headers necessários.
2. **Helmet não aplicado:** `helmet` está nas dependências, mas não é ativado no bootstrap. Avalie habilitá-lo e ajustar cabeçalhos conforme a implantação.
3. **Upload sem limites visíveis:** [src/inventario/inventario.module.ts](src/inventario/inventario.module.ts) não configura tamanho máximo, filtro de MIME/extensão ou limite de quantidade; o nome salvo inclui `originalname`. Restrinja tipos/tamanho, gere nome aleatório no servidor, valide a existência do arquivo e remova o temporário após o processamento, inclusive em caso de erro.
4. **Processo Python:** [src/engine/python.service.ts](src/engine/python.service.ts) não mostra timeout, limite de memória/saída ou encerramento forçado em caso de demora. A mensagem de erro repassa conteúdo de `stderr` ao cliente. Adicione limites e devolva erro genérico ao cliente, mantendo detalhes apenas em logs protegidos.
5. **Status em falha:** se o Python falhar, o projeto pode permanecer como `PROCESSANDO`; trate exceções para atualizar o status para `ERRO` e garantir limpeza do arquivo temporário.
6. **Registro público e senha:** o registro está aberto por projeto, embora sujeito ao rate limit. Confirme se deve ser público. A senha mínima atual é de 6 caracteres; considere uma política mais robusta e controles contra abuso.
7. **Rate limit em múltiplas instâncias:** verifique se o armazenamento padrão do throttler é adequado ao ambiente de produção; em implantação distribuída, uma estratégia compartilhada pode ser necessária.
8. **Configuração e logs do banco:** evite manter configurações paralelas divergentes. A configuração efetiva limita logs em produção, mas a configuração estática separada declara `logging: true`; confirme que ela permanece sem uso e nunca registre URLs ou credenciais.
9. **Parâmetros do cálculo:** os fatores e parâmetros de entrada têm impacto nos resultados regulatórios. Valide intervalos e consistência antes de executar o processamento e mantenha os valores/metodologia documentados.

## Conclusão

O backend está organizado em módulos NestJS, usa PostgreSQL com TypeORM na API e SQLAlchemy no motor Python. Há controles importantes de autenticação, autorização por proprietário, validação, hash de senhas e limitação de requisições. As correções mais relevantes antes de produção são restringir CORS, endurecer o upload e o subprocesso Python, alinhar o esquema PostGIS/entidade e confirmar os fatores de cálculo divergentes.
