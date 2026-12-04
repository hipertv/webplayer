# HiperApps

O pacote contém o player para TV, a área do cliente, o painel administrativo e o servidor Python. A aplicação guarda os dados de cada instalação em SQLite. Use o pacote completo para sincronizar uma TV e um celular.

## Abrir no computador

Requer Python 3.10 ou superior com SQLite 3.35 ou superior. Extraia o ZIP em uma pasta. No Windows, dê dois cliques em **start-hiperapps.cmd**. O lançador abre a TV no navegador e mostra os endereços do painel e da área do cliente. A chave administrativa e o banco ficam no perfil do usuário, em `%LOCALAPPDATA%\HiperApps`. O terminal precisa continuar aberto. Ao atualizar o pacote, abra o lançador da nova pasta para reutilizar o banco.

Para iniciar manualmente, abra um terminal na pasta extraída. Execute no Windows:

```powershell
$env:HIPER_ADMIN_TOKEN = python -c "import secrets; print(secrets.token_urlsafe(32))"
python server.py --port 8080
```

No Linux ou macOS:

```sh
export HIPER_ADMIN_TOKEN="$(python3 -c 'import secrets; print(secrets.token_urlsafe(32))')"
python3 server.py --port 8080
```

Em outra aba do navegador, abra <http://localhost:8080/tv>. A página de apresentação fica em `/site`, o acesso do cliente em `/cliente` e o administrativo em `/admin`. Para consultar a senha administrativa gerada, exiba a variável no terminal que a definiu. Guarde a senha fora da pasta de arquivos públicos.

## Abrir na TV

Em uma rede local confiável, execute `python server.py --host 0.0.0.0 --port 8080`. Defina `HIPER_PUBLIC_URL` com o endereço que a TV consegue acessar, como `http://192.168.1.10:8080`, antes de iniciar o processo. No aplicativo hospedeiro da TV, abra Settings → Start Parameter → Setup e digite o domínio/endereço do servidor com a porta. O servidor responde em `/msx/start.json`. No lançador, selecione **Abrir HiperApps**. O navegador da TV também pode abrir `/tv` diretamente. O suporte a páginas externas, codecs e protocolos de vídeo depende do modelo e da versão do navegador da TV. Valide o fluxo no modelo de destino antes da distribuição.

A instalação gera uma MAC virtual e uma chave secreta. Abra a conta do aparelho para consultar e guardar esses dados. Se o navegador for reinicializado com os dados apagados ou se o domínio mudar, use a recuperação por MAC e chave para voltar à mesma identidade. Mantenha cópias do banco e preserve o mesmo domínio entre versões.

## Administração e ativação

No painel administrativo, ajuste os dias de teste para novas instalações (inicialmente 2), o preço anual e o vitalício. Os preços começam em zero e a cobrança só é liberada quando o titular configurar o plano. Em **Provedores**, cadastre o nome, o DNS público, o valor e a validade. O código de seis dígitos permite ativar pela conta do provedor na TV ou por uma lista do mesmo DNS na área do cliente. O login com usuário e senha verifica a conta na API Xtream do provedor. Guarde o código com o parceiro, pois ele autoriza o vínculo. A validade informada para o provedor controla a licença de parceria. A data retornada pela API da conta controla a validade da lista associada. Para fontes M3U sem data informada, o cliente pode registrar a validade manualmente; uma falha de conexão é informada como erro da origem.

O cliente pode manter várias listas e selecionar a lista atual na TV. A senha opcional é verificada no servidor e vale para a sessão que a desbloqueou. URLs podem conter credenciais de provedores. Restrinja o acesso ao banco, ao volume e às cópias de segurança. A ingestão usa leitura incremental e paginação. O volume máximo depende de espaço em disco, tempo de importação e índices. Não houve ensaio com um bilhão de itens.

## Mercado Pago

Defina as variáveis abaixo no ambiente privado do processo antes de iniciá-lo.

| Variável | Uso |
| --- | --- |
| `HIPER_PUBLIC_URL` | Origem HTTPS pública do servidor, sem caminho ou barra final |
| `MP_ACCESS_TOKEN` | Access token da conta Mercado Pago que recebe os pagamentos |
| `MP_WEBHOOK_SECRET` | Assinatura secreta do webhook da aplicação Mercado Pago |
| `HIPER_ADMIN_TOKEN` | Credencial administrativa longa e aleatória |
| `HIPER_DB` | Caminho do banco persistente, padrão `data/hiperapps.sqlite` |
| `HIPER_HOST`, `PORT` | Interface de escuta e porta do servidor |

No painel do Mercado Pago, habilite as notificações de **Pagamentos** para `https://SEU-DOMINIO/api/payment/webhook`. Use credenciais correspondentes ao ambiente de teste ou produção. A aplicação cria a preferência de Checkout Pro, direciona o cliente à página oficial e espera o webhook assinado. O servidor busca o pagamento pelo ID na API oficial e confere status aprovado, pedido, moeda e valor antes de ativar. A referência do pedido e o ID único do pagamento impedem dupla extensão. O retorno do navegador sozinho não libera a licença. Retorne à área do cliente e recarregue após a confirmação. A homologação financeira exige uma conta de teste e o domínio do titular.

Para atendimento público, termine HTTPS em um proxy reverso, limite o acesso direto à porta do Python, use um volume persistente com permissões restritas e execute backups consistentes do SQLite. O servidor aceita apenas origens HTTP/HTTPS com DNS público para importar catálogos. A hospedagem da prévia visual é independente do serviço que guarda clientes, credenciais e cobranças.

## Agenda, lembretes e gravação automática

O guia XMLTV/EPG permite agendar lembretes e gravações de programas futuros em canais ao vivo. Os agendamentos ficam no SQLite do servidor, vinculados ao dispositivo e à playlist, em vez de depender apenas do `localStorage` da TV. A tela **Agenda** lista os agendamentos, permite cancelar itens pendentes e mostra o estado das gravações. Os lembretes são exibidos enquanto o HIPERAPPS está aberto; o Media Station X não fornece, por si só, um serviço universal de notificações em segundo plano para todas as TVs.

A gravação é feita no servidor por FFmpeg, sem transcodificação, e está **desabilitada por padrão**. Para habilitá-la, use somente listas e transmissões que você possui ou tem autorização para gravar. O servidor precisa ter FFmpeg instalado e estas variáveis privadas configuradas no serviço:

| Variável | Uso |
| --- | --- |
| `HIPER_RECORDING_ENABLED=1` | Habilita o worker de gravação |
| `HIPER_RECORDING_ALLOWED_HOSTS` | Lista separada por vírgulas dos hosts de origem autorizados, por exemplo `stream.exemplo.com,cdn.exemplo.com` |
| `HIPER_RECORDINGS_DIR` | Pasta privada de gravações; por padrão fica ao lado do banco SQLite |
| `HIPER_RECORDING_MAX_GB=20` | Limite de armazenamento monitorado (1 a 500 GB) |
| `HIPER_RECORDING_MAX_CONCURRENT=1` | Quantidade de gravações simultâneas (1 a 4) |

O serviço precisa ter permissão de escrita na pasta de gravações. Na unidade systemd usada na homologação, mantenha essa pasta dentro de `HIPER_DB`/`DADOS`, que já é a área gravável do serviço. Após alterar variáveis do systemd, faça reload e reinicie **somente o serviço de homologação** em uma janela de manutenção.

A gravação usa cópia de áudio/vídeo (`-c copy`) para reduzir CPU; por isso, depende dos codecs e do formato oferecidos pela origem. Não contorna DRM, criptografia, autenticação expirada ou bloqueios do provedor. A validação do host principal não substitui uma política de saída de rede no firewall: use apenas origens confiáveis e configure restrições de tráfego de saída adequadas. O espaço é consumido na VPS, e arquivos concluídos devem ser removidos pelo gerenciador quando não forem mais necessários.

Limitações: não há garantia de gravação em todas as fontes, TVs ou formatos; o início pode atrasar alguns segundos por causa do ciclo do worker; se o serviço ou a origem cair, o agendamento será marcado como falho. Teste com uma transmissão autorizada e curta antes de liberar para clientes.
