-- Local test fixture only, never run against production.
CREATE ROLE authenticated NOLOGIN;
CREATE ROLE anon NOLOGIN;
CREATE ROLE service_role NOLOGIN;
CREATE SCHEMA auth;
CREATE SCHEMA authz;
GRANT USAGE ON SCHEMA auth,authz TO authenticated,anon;
CREATE TABLE auth.users(id uuid PRIMARY KEY);
CREATE TABLE public.organizations(id uuid PRIMARY KEY);
CREATE TABLE public.brands(id uuid PRIMARY KEY,organization_id uuid NOT NULL REFERENCES public.organizations(id));
CREATE TABLE public.articles(id uuid PRIMARY KEY,brand_id uuid NOT NULL REFERENCES public.brands(id));
CREATE TABLE public.websites(id uuid PRIMARY KEY);
CREATE TABLE authz.fixture_roles(user_id uuid, brand_id uuid, role text);
CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $$ SELECT nullif(current_setting('request.jwt.claim.sub',true),'')::uuid $$;
CREATE FUNCTION authz.has_brand_role(p_brand uuid, p_roles text[]) RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
SELECT EXISTS(SELECT 1 FROM authz.fixture_roles WHERE user_id=auth.uid() AND brand_id=p_brand AND role=ANY(p_roles))
$$;
CREATE FUNCTION authz.is_org_admin(p_org uuid) RETURNS boolean LANGUAGE sql STABLE AS $$ SELECT false $$;
CREATE FUNCTION authz.can_view_brand(p_brand uuid) RETURNS boolean LANGUAGE sql STABLE AS $$
SELECT authz.has_brand_role(p_brand,ARRAY['strategist','reviewer','writer','viewer'])
$$;
