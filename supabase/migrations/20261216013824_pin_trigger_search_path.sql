-- As três rotinas de data usam apenas NEW, OLD e funções internas.
-- Fixar a resolução de nomes sem substituir corpos, donos, gatilhos ou permissões.
-- A função de deals é um vestígio opcional anterior à unificação em contacts.
-- Recuo se antes não havia configuração: ALTER FUNCTION public.<nome>() RESET search_path.
DO $migration$
DECLARE
  routine text;
  target oid;
  current_path text;
BEGIN
  PERFORM pg_catalog.set_config('lock_timeout', '2s', true);
  FOREACH routine IN ARRAY ARRAY['set_contact_closed_at', 'update_modified_column', 'set_deal_closed_at']
  LOOP
    target := pg_catalog.to_regprocedure(pg_catalog.format('public.%I()', routine));
    IF target IS NULL AND routine = 'set_deal_closed_at' THEN
      CONTINUE;
    END IF;
    IF NOT EXISTS (
      SELECT FROM pg_catalog.pg_proc
      WHERE oid = target AND prokind = 'f' AND prorettype = 'pg_catalog.trigger'::regtype
        AND NOT prosecdef
        -- Impede a aplicação cega se uma instalação modificou o corpo.
        AND pg_catalog.md5(pg_catalog.btrim(pg_catalog.regexp_replace(
          prosrc, '[[:space:]]+', ' ', 'g'
        ))) = CASE routine
          WHEN 'set_contact_closed_at' THEN 'bacc55d3b76669834a2885dc79b2f6cd'
          WHEN 'set_deal_closed_at' THEN '128aad5a14f0b1f14e038e5e726c5c0c'
          WHEN 'update_modified_column' THEN '8d0d99f0f246f51e6e468e02e03e428b'
        END
    ) THEN
      RAISE EXCEPTION 'Gatilho de data ausente ou incompatível: %', routine;
    END IF;
    SELECT cfg INTO current_path
      FROM pg_catalog.pg_proc AS p
      CROSS JOIN LATERAL pg_catalog.unnest(p.proconfig) AS cfg
      WHERE p.oid = target AND pg_catalog.split_part(cfg, '=', 1) = 'search_path';
    IF current_path IS NULL THEN
      EXECUTE pg_catalog.format('ALTER FUNCTION public.%I() SET search_path TO pg_catalog', routine);
    ELSIF current_path <> 'search_path=pg_catalog' THEN
      RAISE EXCEPTION 'Revisar configuração já existente em %', routine;
    END IF;
  END LOOP;
END;
$migration$;
