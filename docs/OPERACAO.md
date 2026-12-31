# Manual de operação — Premium Firmware Cloud

## Publicar uma versão

1. Crie o pacote no formato Ploader: `ploader.json`, SHA-256 de cada arquivo e os binários ou HEX.
2. Em **Gestão de firmwares**, clique em **Publicar firmware** e selecione a pasta do pacote. Os arquivos declarados devem ficar diretamente nela.
3. Escolha o produto ou crie um identificador e informe a revisão correta de hardware.
4. A engenharia revisa e aprova o pacote. Antes disso, ele não pode ser baixado nem gravado.
5. Use o canal beta para validação e promova a estável depois da aprovação da equipe.

Uma versão publicada é imutável. Para corrigir, publique outra versão ou retire a anterior. Copiar um pacote para a pasta monitorada tem o mesmo efeito de publicá-lo: ele entra na fila da engenharia.

Para reconhecer uma versão já instalada em campo, cadastre também o pacote antigo. O mesmo build cadastrado em mais de um produto, revisão ou versão torna a detecção ambígua e bloqueia a oferta automática.

## Gravar ESP32

1. Abra a plataforma no Chrome ou Edge e clique em **Conectar dispositivo ESP32**.
2. Selecione a porta USB. A leitura identifica o build pelo hash do ELF, sem gravar a flash.
3. Confira o produto e a versão e confirme a gravação.

O nome do conversor USB (CH340, CP210x) identifica o conversor, não o produto.

Não recebem atualização automática:

- builds desconhecidos ou ambíguos;
- equipamentos com várias partições de aplicação (OTA);
- tabela de partições fora do endereço padrão `0x8000`;
- ESP8266 e firmwares sem descritor ESP-IDF;
- chips com Secure Boot, criptografia de flash ou proteção não confirmada.

Mudanças na tabela de partições e recuperação de flash corrompida devem ser feitas em bancada.

## Gravar Arduino Nano / Uno

Escolha o perfil da placa: Nano clássico (57600), Nano com bootloader novo (115200) ou Uno (115200). O sistema exige a assinatura do ATmega328P, grava as páginas da aplicação, lê cada página de volta e reinicia a placa. O bootloader não é alterado.

## Gravar LPC11xxx por J-Link

1. Baixe o pacote da ponte pela plataforma, no computador que tem o J-Link.
2. Extraia em uma pasta nova e execute `INICIAR-JLINK.cmd`.
3. A página detecta a ponte em `127.0.0.1:8792` e preenche o código de pareamento. Se necessário, digite o código manualmente.

Se o software da SEGGER estiver ausente ou o driver apresentar problema, execute `INSTALAR-JLINK.cmd` e inicie a ponte novamente.

## Usuários e perfis

| Perfil | Área administrativa | Gestão de usuários |
|---|---|---|
| Administrador | sim | cria, edita, bloqueia e exclui |
| Gerente | sim | lista e cria técnicos e clientes |
| Técnico | não | não |
| Cliente | não | não |

Todos os perfis consultam, baixam e gravam firmwares aprovados. Bloquear um usuário ou trocar a senha encerra as sessões abertas.

## Senha administrativa

Pare o servidor, execute `npm run setup -- --rotate` e inicie novamente. A nova senha é salva em `.secrets/ACESSO_ADMIN.txt` e as sessões anteriores são invalidadas.

## Backup e recuperação

```powershell
npm run backup
```

O backup copia o banco, os pacotes publicados, a fila de revisão e as credenciais para `backups/`. Ele contém credenciais: guarde em local privado e mantenha uma cópia fora da máquina.

Para restaurar, pare a plataforma, preserve o estado atual e recupere `data/firmware.sqlite`, `repository`, `staging` e `.secrets` do mesmo backup. Remova os arquivos WAL e SHM do banco antigo antes de reiniciar.
