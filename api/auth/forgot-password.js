const {send}=require('../_lib/http');
module.exports = async (req,res) => {
  if(req.method!=='POST') return send(res,405,{error:'Méthode non autorisée.'});
  // Aucun e-mail n'est envoyé tant qu'un fournisseur d'e-mail et les jetons de réinitialisation ne sont pas configurés.
  return send(res,503,{error:'La récupération par e-mail sera activée après la configuration du service d’envoi sécurisé.'});
};
