import argparse
import json
import os
import sys
import uuid

from processor import ErroValidacao, ProcessamentoConfig, processar_inventario


def _uuid(valor: str) -> str:
    try:
        return str(uuid.UUID(valor))
    except ValueError:
        raise argparse.ArgumentTypeError("deve ser um UUID valido")


def _faixa(minimo: float, maximo: float):
    """Aceita valores no intervalo (minimo, maximo]. Espelha a validacao do NestJS."""
    def validar(texto: str) -> float:
        try:
            valor = float(texto)
        except ValueError:
            raise argparse.ArgumentTypeError("deve ser um numero")
        if not (minimo < valor <= maximo):
            raise argparse.ArgumentTypeError(f"fora da faixa ({minimo}, {maximo}]")
        return valor
    return validar


def _arquivo_xlsx(caminho: str) -> str:
    if not caminho.lower().endswith(".xlsx") or not os.path.isfile(caminho):
        raise argparse.ArgumentTypeError("arquivo .xlsx inexistente")
    return caminho


def main() -> None:
    parser = argparse.ArgumentParser(description="Orquestrador do motor AgroIvent.")
    parser.add_argument("--arquivo", required=True, type=_arquivo_xlsx)
    parser.add_argument("--projeto", required=True, type=_uuid)
    parser.add_argument(
        "--tipo_inventario",
        required=True,
        choices=["CENSO_100", "AMOSTRAGEM", "RCF"],
    )
    # Faixas PROVISORIAS: confirmar com o responsavel tecnico
    parser.add_argument("--fator_forma", required=True, type=_faixa(0, 1))
    parser.add_argument("--fator_empilhamento", required=True, type=_faixa(0, 3))
    parser.add_argument("--area_total_projeto", required=True, type=_faixa(0, 1_000_000))
    parser.add_argument("--area_parcela", required=True, type=_faixa(0, 100_000))
    parser.add_argument("--dmc", required=True, type=_faixa(0, 500))
    parser.add_argument(
        "--tipo_referencia_dmc",
        required=True,
        choices=["CAP", "DAP"],
        help="Tipo de referencia para o DMC: CAP (Circunferência a 1,30m) ou DAP (Diâmetro a 1,30m)",
    )
    args = parser.parse_args()

    database_url = os.getenv("DATABASE_URL")
    if not database_url:
        raise RuntimeError("Variavel DATABASE_URL nao definida para processamento.")

    config = ProcessamentoConfig(
        projeto_id=args.projeto,
        caminho_arquivo=args.arquivo,
        tipo_inventario=args.tipo_inventario,
        fator_forma=args.fator_forma,
        fator_empilhamento=args.fator_empilhamento,
        area_total_projeto=args.area_total_projeto,
        area_parcela=args.area_parcela,
        dmc=args.dmc,
        tipo_referencia_dmc=args.tipo_referencia_dmc,
        database_url=database_url,
    )

    try:
        resultado = processar_inventario(config)
    except ErroValidacao as erro:
        # Contrato com o NestJS: prefixo fixo + codigo de saida 2.
        # Somente mensagens escritas por nos (ErroValidacao) podem chegar ao cliente.
        print(f"ERRO_VALIDACAO: {erro}", file=sys.stderr)
        sys.exit(2)

    print(json.dumps(resultado, ensure_ascii=False))


if __name__ == "__main__":
    main()