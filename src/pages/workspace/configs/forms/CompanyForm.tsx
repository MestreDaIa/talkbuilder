"use client";

import { z } from "zod";
import { Controller, useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { useEffect, useState } from "react";

import { FormInputField } from "./components/FormInputField";
import { Label } from "../../../../components/ui/label";
import {
	Select,
	SelectContent,
	SelectItem,
	SelectTrigger,
	SelectValue,
} from "../../../../components/ui/select";
import { Button } from "../../../../components/ui/button";
import { useToast } from "../../../../hooks/use-toast";
import { getSupabase } from "../../../../lib/supabaseClient";
import { useAuth } from "../../../../context/AuthContext";
import { BOOKING_MANAGED_MSG, fetchWorkspaceContext } from "../../../../lib/workspaceContext";

const optionalText = z.string().optional().or(z.literal(""));
const companySchema = z.object({
	name: z.string().min(2, "Nome da empresa é obrigatório"),
	cnpj: optionalText, email: z.string().email("Email inválido").optional().or(z.literal("")),
	phone: optionalText, address: optionalText, sector: optionalText, webSite: optionalText,
});

type CompanyFormData = z.infer<typeof companySchema>;

const EMPTY: CompanyFormData = {
	name: "",
	cnpj: "",
	email: "",
	phone: "",
	address: "",
	sector: "",
	webSite: "",
};

type CompanyFormProps = {
	onNameChange?: (name: string) => void;
};

export function CompanyForm({ onNameChange }: CompanyFormProps = {}) {
	const { toast } = useToast();
	const { user, currentWorkspace, profile } = useAuth();
	const [provisioned, setProvisioned] = useState(false);
	const [loading, setLoading] = useState(true);

	const {
		register,
		handleSubmit,
		control,
		reset,
		formState: { errors, isSubmitting },
	} = useForm<CompanyFormData>({
		resolver: zodResolver(companySchema),
		defaultValues: EMPTY,
	});

	useEffect(() => {
		if (!currentWorkspace) { setLoading(false); return; }
		let cancelled = false;
		fetchWorkspaceContext(currentWorkspace, profile).then((ctx) => {
			if (cancelled) return;
			setProvisioned(ctx.provisioned);
			reset({ name: ctx.company.name, cnpj: ctx.company.cnpj, email: ctx.company.email,
				phone: ctx.company.phone, address: ctx.company.address, sector: ctx.company.sector, webSite: ctx.company.website });
			onNameChange?.(ctx.company.name);
			setLoading(false);
		});
		return () => { cancelled = true; };
	}, [currentWorkspace?.id, reset]);

	async function onSubmit(data: CompanyFormData) {
		if (provisioned || !currentWorkspace) return;
		const { error } = await getSupabase().rpc("save_company_settings", {
			p_workspace_id: currentWorkspace.id,
			p_company: { name: data.name, cnpj: data.cnpj || "", email: data.email || "", phone: data.phone || "",
				address: data.address || "", sector: data.sector || "", website: data.webSite || "" },
		});
		if (error) { toast({ title: "Erro ao salvar empresa", description: error.message, variant: "destructive" }); return; }
		onNameChange?.(data.name);
		toast({ title: "Empresa Salva", description: "As informações da empresa foram atualizadas com sucesso." });
	}

	if (loading) {
		return <div className="text-sm text-gray-500">Carregando...</div>;
	}

	return (
		<form onSubmit={handleSubmit(onSubmit)} className="space-y-4">
			{provisioned && <div className="rounded-lg border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-800">{BOOKING_MANAGED_MSG}</div>}
			<div className="space-y-1">
				<FormInputField
					label="Nome da Empresa"
					name="name"
					register={register}
					errors={errors}
					placeholder="Digite o nome da empresa" disabled={provisioned} readOnly={provisioned}
				/>
			</div>

			<div className="space-y-1">
				<FormInputField
					label="CNPJ"
					name="cnpj"
					register={register}
					errors={errors}
					placeholder="Digite o CNPJ" disabled={provisioned} readOnly={provisioned}
				/>
			</div>
			<div className="space-y-1">
				<FormInputField
					label="Email Comercial"
					name="email"
					register={register}
					errors={errors}
					placeholder="Digite o Email Comercial" disabled={provisioned} readOnly={provisioned}
				/>
			</div>
			<div className="space-y-1">
				<FormInputField
					label="Telefone Comercial"
					name="phone"
					register={register}
					errors={errors}
					placeholder="Digite o Telefone Comercial" disabled={provisioned} readOnly={provisioned}
				/>
			</div>
			<div className="space-y-1">
				<FormInputField
					label="Endereço"
					name="address"
					register={register}
					errors={errors}
					placeholder="Digite o Endereço" disabled={provisioned} readOnly={provisioned}
				/>
			</div>
			<div className="space-y-1">
				<Label> Setor de Atuação</Label>
				<Controller
					name="sector"
					control={control}
					render={({ field }) => (
						<Select onValueChange={field.onChange} value={field.value} disabled={provisioned}>
							<SelectTrigger className="bg-white text-gray-900 border-gray-300">
								<SelectValue placeholder="Selecione um setor" />
							</SelectTrigger>
							<SelectContent>
								<SelectItem value="tecnologia">Tecnologia</SelectItem>
								<SelectItem value="varejo">Varejo</SelectItem>
								<SelectItem value="servicos">Serviços</SelectItem>
								<SelectItem value="industria">Indústria</SelectItem>
								<SelectItem value="saude">Saúde</SelectItem>
								<SelectItem value="educacao">Educação</SelectItem>
								<SelectItem value="financeiro">Financeiro</SelectItem>
								<SelectItem value="outros">Outros</SelectItem>
							</SelectContent>
						</Select>
					)}
				/>
				{errors.sector && <p className="text-red-500">{errors.sector.message}</p>}
			</div>

			<div className="space-y-1">
				<FormInputField
					label="Site"
					name="webSite"
					register={register}
					errors={errors}
					placeholder="Digite o Site" disabled={provisioned} readOnly={provisioned}
				/>
			</div>
			{!provisioned && <Button type="submit" disabled={isSubmitting}>{isSubmitting ? "Salvando..." : "Salvar"}</Button>}
		</form>
	);
}
