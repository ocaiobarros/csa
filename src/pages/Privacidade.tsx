import { LegalPage } from "@/components/LegalPage";
import { Link } from "react-router-dom";
import { openCookiePreferences } from "@/lib/consent";

const Privacidade = () => (
  <LegalPage title="Política de Privacidade" updated="julho de 2026">
    <p>
      Esta política explica como o <strong>CSA-Infra+ Money</strong> trata seus dados pessoais, em
      conformidade com a Lei Geral de Proteção de Dados (Lei nº 13.709/2018 — LGPD).
    </p>

    <h2>1. Quem trata seus dados</h2>
    <p>
      O responsável pelo tratamento (controlador) é o operador do CSA-Infra+ Money. Para questões de
      privacidade, fale pelo WhatsApp oficial do serviço ou pelo e-mail de contato informado no site.
      <span className="text-muted-foreground"> [Operador: preencher razão social/CNPJ e e-mail oficial de contato.]</span>
    </p>

    <h2>2. Quais dados coletamos</h2>
    <ul>
      <li><strong>Cadastro:</strong> nome completo, CPF, data de nascimento, e-mail e número de WhatsApp.</li>
      <li><strong>Uso do serviço:</strong> lançamentos financeiros (receitas, despesas, cobranças), tarefas, compromissos e documentos que você registra.</li>
      <li><strong>Mensagens:</strong> o conteúdo que você envia ao bot no WhatsApp (texto e áudio) para processarmos seu pedido.</li>
      <li><strong>Pagamento:</strong> dados da transação são processados pelo Mercado Pago; não armazenamos dados de cartão.</li>
    </ul>

    <h2>3. Para que usamos</h2>
    <ul>
      <li>Executar o serviço que você contratou (registrar e organizar suas finanças).</li>
      <li>Enviar avisos operacionais (vencimento do plano, lembretes, resumo diário).</li>
      <li>Processar pagamentos e manter o histórico da assinatura.</li>
      <li>Segurança, prevenção a fraude e cumprimento de obrigações legais.</li>
    </ul>

    <h2>4. Base legal</h2>
    <p>
      Tratamos seus dados para <strong>execução do contrato</strong> (o serviço), para
      <strong> cumprimento de obrigação legal</strong> e, quando aplicável, mediante seu
      <strong> consentimento</strong> — que pode ser retirado a qualquer momento.
    </p>

    <h2>5. Compartilhamento</h2>
    <ul>
      <li><strong>Mercado Pago</strong> — processamento dos pagamentos.</li>
      <li><strong>Provedor de IA (Google Gemini)</strong> — para interpretar suas mensagens e transcrever áudios. Não vendemos nem cedemos seus dados para publicidade.</li>
    </ul>

    <h2>6. Retenção e exclusão</h2>
    <p>
      Mantemos seus dados enquanto sua conta estiver ativa. Se o plano vencer, você tem
      <strong> 30 dias de carência</strong> para renovar sem perder nada; após esse prazo, seus dados
      operacionais são <strong>apagados</strong>. Você também pode excluir sua conta a qualquer momento
      em <strong>Meu Perfil → Excluir minha conta</strong>, o que remove login, perfil e dados.
    </p>

    <h2>7. Seus direitos (LGPD)</h2>
    <p>
      Você pode confirmar a existência de tratamento, acessar, corrigir, portar e solicitar a
      eliminação dos seus dados, além de revogar consentimento. Boa parte é autoatendimento em
      "Meu Perfil"; o restante, pelo nosso contato.
    </p>

    <h2>8. Segurança</h2>
    <p>
      Usamos criptografia em trânsito (HTTPS), senhas guardadas com hash, controle de acesso e backups.
      Nenhum sistema é 100% infalível, mas trabalhamos para proteger seus dados.
    </p>

    <h2>9. Cookies</h2>
    <p>
      Usamos cookies <strong>necessários</strong> (essenciais para login, segurança e preferências) e,
      somente com o seu consentimento, cookies de <strong>analytics</strong> e <strong>marketing</strong>.
      Você pode conceder, revisar ou revogar sua autorização a qualquer momento:{" "}
      <button
        type="button"
        onClick={() => openCookiePreferences()}
        className="font-medium text-primary underline underline-offset-2"
      >
        gerenciar preferências de cookies
      </button>.
    </p>

    <h2>10. Alterações</h2>
    <p>Podemos atualizar esta política; a data no topo indica a versão vigente.</p>

    <p className="pt-4">
      Veja também os nossos <Link to="/termos">Termos de Uso</Link>.
    </p>
  </LegalPage>
);

export default Privacidade;
