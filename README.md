<div align="center">

# Premium Firmware Cloud

**Catálogo, aprovação e gravação de firmwares direto pelo navegador.**

![Versão](https://img.shields.io/badge/vers%C3%A3o-1.1.1-1d5c3f)
![Node.js](https://img.shields.io/badge/Node.js-24_LTS-339933?logo=nodedotjs&logoColor=white)
![TypeScript](https://img.shields.io/badge/TypeScript-5.9-3178C6?logo=typescript&logoColor=white)
![React](https://img.shields.io/badge/React-19-20232A?logo=react&logoColor=61DAFB)
![Fastify](https://img.shields.io/badge/Fastify-5-000000?logo=fastify&logoColor=white)
![SQLite](https://img.shields.io/badge/SQLite-nativo-003B57?logo=sqlite&logoColor=white)

<img src="docs/images/login.png" alt="Tela de entrada do Premium Firmware Cloud" width="900">

</div>

## Sobre

O Premium Firmware Cloud centraliza os firmwares da Premium Tecnologia. A engenharia publica e aprova cada versão; o técnico conecta a placa ao próprio computador e grava pelo Chrome ou Edge. O servidor não precisa ter nenhum gravador conectado.

## Recursos

- **Catálogo versionado:** produtos, revisões de hardware, versões SemVer imutáveis e canais estável e beta.
- **Aprovação da engenharia:** pacotes novos ficam em análise e só podem ser baixados ou gravados depois de aprovados.
- **Identificação do equipamento:** lê o build instalado no ESP32 e indica a atualização compatível.
- **Integridade verificada:** SHA-256 antes da gravação e conferência da memória ao gravar.
- **Pasta monitorada:** pacotes copiados para a pasta de firmwares aparecem no catálogo em tempo real; duplicidades viram conflito.
- **Perfis de acesso:** Administrador, Gerente, Técnico e Cliente, com histórico de atividades.

## Plataformas suportadas

| Plataforma | Conexão | Observação |
|---|---|---|
| ESP32 (Espressif) | USB, pelo navegador | Identificação automática do build e atualização |
| Arduino Nano / Uno (ATmega328P) | USB, pelo navegador | Protocolo STK500v1, com leitura de verificação |
| NXP LPC11xxx | J-Link, por ponte local | Requer Windows e o software da SEGGER no computador do gravador |

A gravação por USB usa a Web Serial API e exige Chrome ou Edge no computador.

## Telas

| Visão geral | Repositório |
|---|---|
| ![Visão geral](docs/images/visao-geral.png) | ![Repositório](docs/images/repositorio.png) |
| **Dispositivo USB** | **Gestão de firmwares** |
| ![Dispositivo USB](docs/images/dispositivo-usb.png) | ![Gestão de firmwares](docs/images/administracao.png) |

<sub>Capturas feitas em ambiente local, com produtos de demonstração.</sub>

## Arquitetura

```mermaid
flowchart LR
    ENG[Engenharia] -->|publica e aprova| API[API Fastify]
    PASTA[Pasta de firmwares] -->|monitoramento| API
    API --- DB[(SQLite)]
    API --- REPO[(Repositório de arquivos)]
    API -->|HTTPS| WEB[Navegador do técnico]
    WEB -->|Web Serial| USB[ESP32 / Arduino]
    WEB -->|ponte local| JL[J-Link / LPC11xxx]
```

## Como executar

Requisitos: Node.js 24 e npm. No PowerShell:

```powershell
git clone https://github.com/Nelsonbjunior/FW_PRE_WEB.git
cd FW_PRE_WEB
npm ci
npm run setup
npm run build
$env:FW_FIRMWARE_DIR = "$PWD\FIRMWARE"
npm start
```

Este repositório não inclui firmwares: o catálogo começa vazio.

Acesse `http://127.0.0.1:8791` com o usuário `admin`. A senha é gerada pelo `setup` e salva em `.secrets/ACESSO_ADMIN.txt`, fora do Git.

### Variáveis de ambiente

| Variável | Padrão | Função |
|---|---|---|
| `PORT` | `8791` | Porta HTTP local |
| `FW_FIRMWARE_DIR` | `D:/PREMIUM/Ploader/Firmwares` | Pasta de firmwares monitorada |
| `FW_EXTRA_ORIGINS` | vazio | Origens adicionais permitidas, separadas por vírgula |
| `FW_LOGIN_MAX` | `8` | Tentativas de login por IP a cada 15 minutos |
| `FW_SECURITY_CONTACT` | `mailto:security@appdevtest.shop` | Contato publicado em `security.txt` |

Ao usar outra porta, inclua a nova origem em `FW_EXTRA_ORIGINS`.

## Testes

```powershell
npm test
npm run test:browser
```

Três testes de `npm test` usam pacotes reais em `D:\PREMIUM\Ploader\Firmwares` e falham em máquinas sem essa pasta. O teste de navegador requer o Microsoft Edge e a plataforma em execução.

## Segurança

- Sessão em cookie `HttpOnly` e `SameSite=Strict`, com proteção CSRF.
- Bloqueio progressivo contra tentativas repetidas de login.
- Content Security Policy, HSTS em HTTPS e validação de host e origem.
- Verificação de chip, capacidade e layout de partições antes de gravar um ESP32.
- Chips com Secure Boot ou criptografia de flash não são gravados pelo fluxo automático.

## Estrutura

```text
src/               interface React e gravação por USB
server/            API, autenticação, catálogo e monitoramento da pasta
shared/            tipos e leitura de imagens ESP
jlink-companion/   ponte local para o J-Link
scripts/           instalação, importação, backup e supervisão
tests/             testes automatizados
docs/              manual de operação e imagens
```

## Documentação

- [Manual de operação](docs/OPERACAO.md): publicação, limites da detecção, J-Link, backup e recuperação.

---

<div align="center">
<sub>© 2026 Premium Tecnologia. Todos os direitos reservados.</sub>
</div>
