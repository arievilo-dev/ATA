#!/usr/bin/env python3
"""Gerencia usuários e tokens em config/usuarios-ata.json (sem expor senhas no histórico do terminal)."""

import argparse
import getpass
import hashlib
import json
import pathlib
import secrets
import sys

ROOT = pathlib.Path(__file__).resolve().parent.parent
USERS_FILE = ROOT / "config" / "usuarios-ata.json"
ENV_FILE = ROOT / ".env"


def ensure_env_secret() -> None:
    if not ENV_FILE.exists():
        return
    txt = ENV_FILE.read_text(encoding="utf-8")
    lines = txt.splitlines()
    has_secret = False
    updated = []
    for line in lines:
        if line.startswith("ATA_AUTH_SECRET="):
            val = line.split("=", 1)[1].strip()
            if val:
                has_secret = True
                updated.append(line)
            else:
                updated.append(f"ATA_AUTH_SECRET={secrets.token_hex(32)}")
                has_secret = True
        else:
            updated.append(line)
    if not has_secret:
        updated.append(f"ATA_AUTH_SECRET={secrets.token_hex(32)}")
    if not any(l.startswith("GEMINI_TTS_MODEL=") for l in updated):
        updated.append("GEMINI_TTS_MODEL=gemini-3.8-flash-lite-tts")
    ENV_FILE.write_text("\n".join(updated) + "\n", encoding="utf-8")


def main() -> int:
    parser = argparse.ArgumentParser(description="Cadastrar ou atualizar usuário do ATA")
    parser.add_argument("usuario", nargs="?", help="Login do usuário (ex.: arievilo, maria, tablet-sala)")
    parser.add_argument("--nome", default="", help="Nome de exibição (ex.: Davidson)")
    parser.add_argument("--perfil", choices=["admin", "morador", "casa"], default="admin", help="Nível de acesso")
    parser.add_argument("--gerar-token", action="store_true", help="Gera um api_token fixo (para IoT/Casa Inteligente) em vez de senha")
    parser.add_argument("--listar", action="store_true", help="Lista os usuários cadastrados")
    parser.add_argument("--remover", metavar="USUARIO", help="Remove um usuário existente")
    args = parser.parse_args()

    USERS_FILE.parent.mkdir(parents=True, exist_ok=True)
    data = {"usuarios": []}
    if USERS_FILE.exists():
        try:
            data = json.loads(USERS_FILE.read_text(encoding="utf-8"))
            if not isinstance(data.get("usuarios"), list):
                data["usuarios"] = []
        except Exception:
            data = {"usuarios": []}

    if args.listar:
        if not data["usuarios"]:
            print("Nenhum usuário cadastrado em config/usuarios-ata.json.")
            return 0
        for u in data["usuarios"]:
            modo = "api_token" if u.get("api_token") else "senha_sha256"
            print(f"- {u.get('usuario')} | nome={u.get('nome') or '-'} | perfil={u.get('perfil')} | ativo={u.get('ativo', True)} | auth={modo}")
        return 0

    if args.remover:
        alvo = args.remover.strip().lower()
        antes = len(data["usuarios"])
        data["usuarios"] = [u for u in data["usuarios"] if str(u.get("usuario", "")).lower() != alvo]
        USERS_FILE.write_text(json.dumps(data, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
        print(f"Removido: {antes - len(data['usuarios'])} registro(s).")
        return 0

    if not args.usuario:
        parser.print_help()
        return 1

    login = args.usuario.strip().lower()
    nome = args.nome.strip() or args.usuario.strip()

    entry = {
        "usuario": login,
        "nome": nome,
        "perfil": args.perfil,
        "ativo": True,
    }

    if args.gerar_token:
        token_iot = f"ata_{secrets.token_urlsafe(32)}"
        entry["api_token"] = token_iot
        print(f"\nToken fixo gerado para '{login}' (guarde em local seguro):\n{token_iot}\n")
    else:
        s1 = getpass.getpass(f"Digite a senha para '{login}': ")
        if len(s1) < 6:
            print("Erro: use uma senha com pelo menos 6 caracteres.", file=sys.stderr)
            return 1
        s2 = getpass.getpass("Confirme a senha: ")
        if s1 != s2:
            print("Erro: as senhas não conferem.", file=sys.stderr)
            return 1
        salt = secrets.token_hex(16)
        digest = hashlib.sha256(f"{salt}:{s1}".encode("utf-8")).hexdigest()
        entry["salt"] = salt
        entry["senha_sha256"] = digest

    existente_idx = next((i for i, u in enumerate(data["usuarios"]) if str(u.get("usuario", "")).lower() == login), None)
    if existente_idx is not None:
        data["usuarios"][existente_idx] = entry
        acao_txt = "atualizado"
    else:
        data["usuarios"].append(entry)
        acao_txt = "cadastrado"

    USERS_FILE.write_text(json.dumps(data, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    ensure_env_secret()
    print(f"Usuário '{login}' ({args.perfil}) {acao_txt} com sucesso em config/usuarios-ata.json!")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
