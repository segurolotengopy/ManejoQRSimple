# 08 — Agentes de Claude Code

Los 6 subagentes están en `.claude/agents/`. Se cargan solos al abrir Claude
Code en el repositorio; verificar con `/agents`.

## Mapa: etapa → agente

```
DISEÑO          ██ arquitecto            decide y documenta (ADR)
CONSTRUCCIÓN    ██ backend-dev           implementa los paquetes TypeScript (salvo yape-scraper) con TDD
                ██ scraper-yape          todo lo que toque la consola Yape BCP
                ██ test-engineer         diseña y audita la batería de tests
VERIFICACIÓN    ██ code-reviewer         defectos en el diff
                ██ security-auditor      fraude, secretos, contención del scraper
```

## Tabla de referencia

| Agente | Cuándo se invoca | Modelo | Herramientas |
|---|---|---|---|
| `arquitecto` | Funcionalidad nueva, cambio de límites entre módulos, elección entre enfoques | opus | lectura + web + Write (solo ADR) |
| `backend-dev` | Cualquier paquete TypeScript salvo `yape-scraper`: dominio, adaptadores de banco, almacenes, composición, Functions, consola | sonnet | lectura, edición, shell |
| `scraper-yape` | Cualquier cambio en `yape-scraper`, mapeo de la consola, fixtures | sonnet | lectura, edición, shell |
| `test-engineer` | Diseño y auditoría de tests, cobertura, tests intermitentes | sonnet | lectura, edición, shell |
| `security-auditor` | Antes de cada merge a `main`; todo lo que toque conciliación, webhook o secretos | opus | solo lectura + shell |
| `code-reviewer` | Antes de abrir un PR | opus | lectura + shell |

> La fuente de verdad del modelo es el campo `model` de cada archivo en
> `.claude/agents/`. Los agentes en `opus` son aquellos donde la salida es el
> veredicto y nadie la vuelve a mirar: diseño, revisión y seguridad. Los de
> `sonnet` ejecutan lo ya planificado y después pasan pruebas o un revisor.
> `security-auditor` y `code-reviewer` no pueden editar: auditan, no "arreglan".

Criterios de creación/ajuste de agentes: los de `docs/06-agentes.md` de
WhatsApp-Modular (la `description` del frontmatter es el disparador; escribirla
como condición de uso, no como rol).

## Combinaciones que funcionan bien

**Antes de un merge a `main`:**

```
"Usa code-reviewer sobre el diff contra main. Después pasa los hallazgos a
 security-auditor para que verifique impacto de fraude o fuga."
```

**Al empezar el scraper:**

```
"scraper-yape: con las capturas de docs/consola-yape/, completa el mapa de
 docs/03 §6. No escribas código hasta que el mapa esté aprobado."
```
