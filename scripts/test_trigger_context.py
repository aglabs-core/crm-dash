"""Execute com python3 scripts/test_trigger_context.py, somente em Docker local.
Confere a migração contra o código de data original em um Postgres descartável.
Nenhum arquivo montado, rede, credencial ou registro real.
"""
from pathlib import Path
from subprocess import run
from time import sleep
import re
from uuid import uuid4


ROOT = Path(__file__).resolve().parents[1] / "supabase/migrations"
IMAGE = "postgres@sha256:e5d2edd28b1f8d40a0a6c0c9cdc545b19b56a0d5d88f94bc11a97d970d4700d0"
DOCKER = ["docker", "--host=unix:///var/run/docker.sock"]
MIGRATION, = ROOT.glob("*_pin_trigger_search_path.sql")


def original(source, name):
    source_file, = ROOT.glob("*_" + source + ".sql")
    text = source_file.read_text(encoding="utf-8")
    start = text.index("CREATE OR REPLACE FUNCTION " + name + "()")
    end = re.search(r"\$\$\s+language\s+'?plpgsql'?\s*;", text[start:], re.IGNORECASE)
    if not end:
        raise ValueError("Definição de gatilho incompleta")
    return text[start:start + end.end()]



def main():
    container = run([*DOCKER, "run", "-d", "--pull=never", "--network=none",
                     "--name", "crm-datas-" + uuid4().hex[:12],
                     "--memory=300m", "--cpus=1", "--tmpfs",
                     "/var/lib/postgresql/data:rw,size=128m",
                     "-e", "POSTGRES_HOST_AUTH_METHOD=trust",
                     IMAGE, "-c", "listen_addresses="],
                    capture_output=True, text=True, timeout=30, check=True).stdout.strip()
    if not re.fullmatch(r"[0-9a-f]{64}", container):
        raise RuntimeError("Contêiner local inválido")
    count = 0

    def sql(stmt, reject=None):
        nonlocal count
        res = run([*DOCKER, "exec", "-i", container, "psql", "-X", "-qAt",
                   "-U", "postgres", "-v", "ON_ERROR_STOP=1"],
                  input=stmt, timeout=15, capture_output=True, text=True)
        if reject:
            if not res.returncode or reject not in res.stderr:
                raise AssertionError("Ausente a recusa " + reject)
            count += 1
            return
        if res.returncode:
            raise AssertionError(res.stderr)
        return res.stdout.strip()

    def eq(stmt, expected):
        nonlocal count
        got = sql(stmt)
        if expected != got:
            raise AssertionError(f"Esperado {expected!r}, observado {got!r}")
        count += 1

    try:
        for _ in range(60):
            if run([*DOCKER, "exec", container, "pg_isready", "-U", "postgres"],
                   capture_output=True, timeout=4).returncode == 0:
                # A inicialização da imagem inicia um segundo processo depois
                # do servidor temporário. Só prosseguir com o processo definitivo.
                if run([*DOCKER, "exec", container, "cat", "/proc/1/comm"],
                       capture_output=True, text=True, timeout=4).stdout.strip() == "postgres":
                    break
            sleep(0.25)
        else:
            raise TimeoutError("PostgreSQL descartável indisponível")
        sql(original("unify_pipeline_on_contacts", "set_contact_closed_at"))
        sql(original("initial_schema", "update_modified_column"))
        migration = MIGRATION.read_text(encoding="utf-8")
        present = """select count(*) from pg_proc where pronamespace='public'::regnamespace
                     and proconfig @> array['search_path=pg_catalog'] and not prosecdef"""
        eq(present, "0")
        sql("alter function public.update_modified_column() set search_path to public")
        sql(migration, "Revisar configuração")
        eq(present, "0")
        sql("alter function public.update_modified_column() reset search_path")
        sql(migration)
        eq(present, "2")
        sql(original("professional_upgrade", "set_deal_closed_at"))
        sql("""create role operador nologin;
            create table contacts(id int primary key, status text, closed_at timestamptz, updated_at timestamptz);
            create table tasks(id int primary key, updated_at timestamptz);
            create trigger fechar before insert or update on contacts
              for each row execute function set_contact_closed_at();
            create trigger alterar before update on contacts
              for each row execute function update_modified_column();
            create trigger tarefa before update on tasks
              for each row execute function update_modified_column();
            grant select, insert, update on contacts,tasks to operador;
            alter table contacts enable row level security;
            create policy proprio on contacts to operador using (id=1) with check(id=1);
            insert into contacts(id,status) values(2,'Cliente');
            insert into tasks values(1,null);""")
        signature = """select oid,proowner,proacl,md5(prosrc),prosecdef
                       from pg_proc where pronamespace='public'::regnamespace order by oid"""
        before = sql(signature)
        sql(migration)
        sql(migration)
        eq(present, "3")
        eq(signature, before)
        prefix = "set role operador; "
        eq(prefix + "insert into contacts(id,status) values(1,'Lead') returning closed_at is null", "t")
        eq(prefix + "update contacts set status='Cliente' returning closed_at=now() and updated_at=now()", "t")
        eq(prefix + "update contacts set closed_at='2020-01-01Z' returning closed_at='2020-01-01Z'", "t")
        eq(prefix + "update contacts set status='Inativo' returning closed_at='2020-01-01Z'", "t")
        eq(prefix + "update contacts set status='Lead' returning closed_at is null", "t")
        eq(prefix + "update contacts set status='Arquivado' returning closed_at=now()", "t")
        eq(prefix + "update tasks set updated_at=null returning updated_at=now()", "t")
        eq(prefix + "select count(*) from contacts", "1")
        eq("select status from contacts where id=2", "Cliente")
        for name in ("update_modified_column", "set_deal_closed_at", "set_contact_closed_at"):
            sql(f"alter function public.{name}() reset search_path")
        eq(present, "0")
        eq(signature, before)
        sql("""create or replace function public.set_deal_closed_at()
               returns trigger as $$ begin return new; end; $$ language plpgsql""")
        sql(migration, "incompatível")
        eq(present, "0")
        sql("drop function public.set_deal_closed_at()")
        sql(migration)
        eq(present, "2")
        sql("alter function public.set_contact_closed_at() security definer")
        sql(migration, "incompatível")
    finally:
        run([*DOCKER, "rm", "-fv", container], capture_output=True, timeout=20, check=True)
    print(f"{count} conferências de dados fictícios e contexto aprovadas. Banco descartado.")


if __name__ == "__main__":
    main()
