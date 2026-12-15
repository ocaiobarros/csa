import { LegalPage } from "@/components/LegalPage";
import { Link } from "react-router-dom";

const Termos = () => (
  <LegalPage title="Termos de Uso" updated="julho de 2026">
    <p>
      Ao criar uma conta e usar o <strong>CSA-Infra+ Money</strong>, você concorda com estes termos.
      Leia com atenção.
    </p>

    <h2>1. O serviço</h2>
    <p>
      O CSA-Infra+ Money é um assistente de finanças pessoais operado principalmente por WhatsApp, com
      painel na web. Ele registra e organiza receitas, despesas, cobranças, tarefas, compromissos e
      documentos que você informa.
    </p>

    <h2>2. Conta e responsabilidade</h2>
    <ul>
      <li>Você é responsável pelos dados que cadastra e por manter sua senha em segurança.</li>
      <li>O número de WhatsApp cadastrado é a chave que liga você ao bot — mantenha-o atualizado.</li>
      <li>É proibido usar o serviço para fins ilícitos ou tentar burlar/abusar do sistema.</li>
    </ul>

    <h2>3. Plano, pagamento e renovação</h2>
    <ul>
      <li>O plano é pago via <strong>Pix</strong>, com vigência de 30 dias por pagamento.</li>
      <li><strong>Não há cobrança recorrente automática</strong>: a renovação é feita por um novo Pix quando você quiser continuar.</li>
      <li>Enviamos avisos antes do vencimento. Renovar cedo <strong>soma</strong> os dias — você não perde o tempo restante.</li>
      <li>Recursos pagos (bot, relatórios, etc.) exigem plano ativo.</li>
    </ul>

    <h2>4. Cancelamento e exclusão</h2>
    <p>
      Para cancelar, basta não renovar — o acesso pago encerra no fim da vigência. Após o vencimento
      há <strong>30 dias de carência</strong> para renovar sem perder dados; depois disso, os dados
      operacionais são apagados. Você pode excluir a conta a qualquer momento em "Meu Perfil".
    </p>

    <h2>5. Reembolso</h2>
    <p>
      Pagamentos de Pix já processados correspondem ao período de acesso liberado. Em caso de cobrança
      indevida ou problema técnico, fale com o suporte que analisamos.
    </p>

    <h2>6. Disponibilidade</h2>
    <p>
      Nos esforçamos para manter o serviço no ar, mas ele pode ter interrupções (manutenção, falhas de
      terceiros como WhatsApp/Mercado Pago). O serviço é fornecido "no estado em que se encontra".
    </p>

    <h2>7. Limitação de responsabilidade</h2>
    <p>
      O CSA-Infra+ Money é uma ferramenta de organização; as decisões financeiras são suas. Não nos
      responsabilizamos por perdas decorrentes do uso, na máxima extensão permitida em lei.
    </p>

    <h2>8. Alterações</h2>
    <p>Podemos ajustar estes termos; a data no topo indica a versão vigente.</p>

    <p className="pt-4">
      Veja também a nossa <Link to="/privacidade">Política de Privacidade</Link>.
    </p>
  </LegalPage>
);

export default Termos;
